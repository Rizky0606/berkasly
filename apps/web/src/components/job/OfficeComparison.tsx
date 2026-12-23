'use client';

import type { FileDto } from '../../lib/files/service.js';
import { messages } from '../../messages/id.js';
import PdfViewer from './PdfViewer.js';

const jobMessages = messages.job;

export interface OfficeComparisonProps {
  input: FileDto;
  output: FileDto;
  preview: FileDto;
  operation: 'pdf.to_docx' | 'pdf.to_xlsx';
  sourcePageCount?: number;
  resultPageCount?: number;
  sourceRuledTableCount?: number;
  resultItemCount?: number;
  fidelityWarning: string;
}

function countLabel(value: number | undefined): string {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? String(value)
    : jobMessages.notAvailable;
}

export default function OfficeComparison({
  input,
  output,
  preview,
  operation,
  sourcePageCount,
  resultPageCount,
  sourceRuledTableCount,
  resultItemCount,
  fidelityWarning
}: Readonly<OfficeComparisonProps>) {
  const officeMetricLabel = operation === 'pdf.to_docx' ? jobMessages.docxTableCount : jobMessages.xlsxSheetCount;
  return (
    <section className="office-comparison-panel" aria-labelledby="office-comparison-title">
      <div className="section-heading">
        <div>
          <p className="eyebrow">{jobMessages.officeComparison.eyebrow}</p>
          <h2 id="office-comparison-title">{jobMessages.officeComparison.title}</h2>
          <p>{jobMessages.officeComparison.description}</p>
        </div>
      </div>
      <p className="office-comparison-warning" role="note">{fidelityWarning}</p>
      <dl className="office-comparison-metrics">
        <div><dt>{jobMessages.officeComparison.sourcePages}</dt><dd>{countLabel(sourcePageCount)}</dd></div>
        <div><dt>{jobMessages.officeComparison.resultPages}</dt><dd>{countLabel(resultPageCount)}</dd></div>
        <div><dt>{jobMessages.officeComparison.sourceTables}</dt><dd>{countLabel(sourceRuledTableCount)}</dd></div>
        <div><dt>{officeMetricLabel}</dt><dd>{countLabel(resultItemCount)}</dd></div>
      </dl>
      <div className="office-comparison-grid">
        <article>
          <h3>{jobMessages.officeComparison.sourcePdf}</h3>
          <PdfViewer
            fileUrl={`/api/files/${encodeURIComponent(input.id)}/preview`}
            fileName={input.name}
            pageCount={sourcePageCount}
          />
        </article>
        <article>
          <h3>{jobMessages.officeComparison.resultPdf}</h3>
          <PdfViewer
            fileUrl={`/api/files/${encodeURIComponent(preview.id)}/preview`}
            fileName={output.name}
            pageCount={resultPageCount}
          />
        </article>
      </div>
    </section>
  );
}
