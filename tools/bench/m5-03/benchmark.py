#!/usr/bin/env python3
"""Generate and measure isolated PDF-to-Office candidate conversions."""

from __future__ import annotations

import json
import resource
import subprocess
import sys
import time
from pathlib import Path

INPUT = Path("/input/input.pdf")
RESULTS = Path("/results")
EXPECTED_PAGES = 3
TABLES_PER_PAGE = 2


def generate() -> None:
    from reportlab.lib.pagesizes import letter
    from reportlab.pdfgen.canvas import Canvas

    path = Path(sys.argv[2])
    path.parent.mkdir(parents=True, exist_ok=True)
    canvas = Canvas(str(path), pagesize=letter, pageCompression=1)
    for page_number in range(1, EXPECTED_PAGES + 1):
        canvas.setFont("Helvetica-Bold", 16)
        canvas.drawString(50, 750, f"SYNTHETIC PAGE {page_number}")
        canvas.setFont("Helvetica", 10)
        canvas.drawString(50, 730, "Berkasly synthetic PDF export benchmark; no user data.")
        for table_number in range(1, TABLES_PER_PAGE + 1):
            left = 50
            top = 680 - (table_number - 1) * 170
            col_width = 125
            row_height = 24
            rows = 5
            cols = 4
            for row in range(rows + 1):
                y = top - row * row_height
                canvas.line(left, y, left + cols * col_width, y)
            for col in range(cols + 1):
                x = left + col * col_width
                canvas.line(x, top, x, top - rows * row_height)
            for row in range(rows):
                for col in range(cols):
                    value = (
                        f"P{page_number}-T{table_number}-R{row}-C{col}"
                        if row == 0
                        else f"cell {page_number}.{table_number}.{row}.{col}"
                    )
                    canvas.setFont("Helvetica-Bold" if row == 0 else "Helvetica", 8)
                    canvas.drawString(left + col * col_width + 4, top - (row + 1) * row_height + 8, value)
        canvas.showPage()
    canvas.save()


def peak_memory_bytes() -> int:
    try:
        return int(Path("/sys/fs/cgroup/memory.peak").read_text(encoding="ascii").strip())
    except (FileNotFoundError, ValueError):
        return resource.getrusage(resource.RUSAGE_SELF).ru_maxrss * 1024


def run_docx() -> dict[str, object]:
    from docx import Document
    from docx_from_pdf import Converter
    from pypdfium2 import PdfDocument

    output = RESULTS / "converted.docx"
    source = PdfDocument(str(INPUT))
    source_pages = len(source)
    source.close()

    converter = Converter(str(INPUT))
    started = time.perf_counter()
    try:
        converter.convert(
            str(output),
            debug=False,
            ignore_page_error=False,
            multi_processing=False,
            raw_exceptions=True,
        )
    finally:
        converter.close()
    elapsed_ms = round((time.perf_counter() - started) * 1000, 2)

    document = Document(str(output))
    text_parts = [paragraph.text for paragraph in document.paragraphs]
    text_parts.extend(cell.text for table in document.tables for row in table.rows for cell in row.cells)
    text = "\n".join(text_parts)
    page_markers = [
        f"P{page}-T{table}-R0-C0"
        for page in range(1, source_pages + 1)
        for table in range(1, TABLES_PER_PAGE + 1)
    ]
    subprocess.run(
        [
            "libreoffice",
            "-env:UserInstallation=file:///tmp/lo-profile",
            "--headless",
            "--convert-to",
            "pdf",
            "--outdir",
            "/tmp",
            str(output),
        ],
        check=True,
        capture_output=True,
        text=True,
        timeout=120,
    )
    rendered = PdfDocument("/tmp/converted.pdf")
    rendered_pages = len(rendered)
    rendered.close()
    result = {
        "engine": "docx-from-pdf==0.1.8",
        "input_pages": source_pages,
        "expected_tables": EXPECTED_PAGES * TABLES_PER_PAGE,
        "output_section_pages": len(document.sections),
        "rendered_output_pages": rendered_pages,
        "page_count_matches": rendered_pages == source_pages,
        "page_count_basis": "LibreOffice headless PDF render of the DOCX",
        "source_table_count": EXPECTED_PAGES * TABLES_PER_PAGE,
        "output_tables": len(document.tables),
        "page_markers_present": all(marker in text for marker in page_markers),
        "page_markers_expected": page_markers,
        "page_markers_found": [marker for marker in page_markers if marker in text],
        "paragraph_count": len(document.paragraphs),
        "table_cell_text_samples": [
            cell.text for table in document.tables for row in table.rows for cell in row.cells if cell.text.strip()
        ][:24],
        "elapsed_ms": elapsed_ms,
        "peak_rss_bytes": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss * 1024,
        "output_bytes": output.stat().st_size,
    }
    return result


def run_xlsx() -> dict[str, object]:
    import camelot
    import pypdfium2 as pdfium
    from openpyxl import Workbook, load_workbook

    source = pdfium.PdfDocument(str(INPUT))
    source_pages = len(source)
    source.close()
    workbook = Workbook()
    workbook.remove(workbook.active)
    started = time.perf_counter()
    tables = camelot.read_pdf(str(INPUT), pages="all", flavor="lattice", parallel=False)
    page_markers = [
        f"P{page}-T{table}-R0-C0"
        for page in range(1, source_pages + 1)
        for table in range(1, TABLES_PER_PAGE + 1)
    ]
    extracted_text = "\n".join(str(cell) for table in tables for row in table.df.values.tolist() for cell in row)
    for index, table in enumerate(tables, start=1):
        sheet = workbook.create_sheet(f"P{table.page}T{index}")
        for row in table.df.values.tolist():
            sheet.append([str(cell) for cell in row])
    extracted_tables = len(tables)
    output = RESULTS / "converted.xlsx"
    workbook.save(output)
    elapsed_ms = round((time.perf_counter() - started) * 1000, 2)

    verified = load_workbook(output, read_only=True, data_only=True)
    sheet_count = len(verified.sheetnames)
    output_text = "\n".join(str(cell.value) for sheet in verified.worksheets for row in sheet.iter_rows() for cell in row)
    verified.close()
    result = {
        "engine": "camelot-py==2.3.0 + openpyxl==3.1.5 (lattice)",
        "input_pages": source_pages,
        "expected_tables": EXPECTED_PAGES * TABLES_PER_PAGE,
        "extracted_tables": extracted_tables,
        "pages_with_tables": len({table.page for table in tables}),
        "pages_with_tables_matches": len({table.page for table in tables}) == source_pages,
        "page_markers_present": all(marker in extracted_text for marker in page_markers),
        "page_markers_found": [marker for marker in page_markers if marker in extracted_text],
        "output_page_markers_present": all(marker in output_text for marker in page_markers),
        "output_page_markers_found": [marker for marker in page_markers if marker in output_text],
        "output_sheets": sheet_count,
        "elapsed_ms": elapsed_ms,
        "container_peak_memory_bytes": peak_memory_bytes(),
        "output_bytes": output.stat().st_size,
    }
    return result


def main() -> None:
    mode = sys.argv[1]
    if mode == "generate":
        generate()
        return
    if mode == "run-docx":
        result = run_docx()
    elif mode == "run-xlsx":
        result = run_xlsx()
    else:
        raise ValueError(f"Unknown mode: {mode}")

    RESULTS.mkdir(parents=True, exist_ok=True)
    result_path = RESULTS / f"{mode}.json"
    result_path.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(result, indent=2), file=sys.stderr)
    if result["output_bytes"] <= 0:
        raise RuntimeError("Conversion output is empty")
    if mode == "run-docx" and (
        result["output_tables"] != result["expected_tables"]
        or not result["page_markers_present"]
        or not result["page_count_matches"]
    ):
        raise RuntimeError("DOCX contents or table count differs from the synthetic source")
    if mode == "run-xlsx" and (
        result["extracted_tables"] != result["expected_tables"]
        or result["output_sheets"] != result["expected_tables"]
        or not result["pages_with_tables_matches"]
        or not result["page_markers_present"]
        or not result["output_page_markers_present"]
    ):
        raise RuntimeError("XLSX table/sheet count differs from the synthetic source")


if __name__ == "__main__":
    main()
