'use client';

import { useState } from 'react';

import type { FileDto } from '../../lib/files/service.js';
import { messages } from '../../messages/id';
import PdfViewer from './PdfViewer';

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

type ViewMode = 'side-by-side' | 'source' | 'result';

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
  const [viewMode, setViewMode] = useState<ViewMode>('side-by-side');
  const officeMetricLabel = operation === 'pdf.to_docx' ? jobMessages.docxTableCount : jobMessages.xlsxSheetCount;

  return (
    <section className="office-comparison-panel" aria-labelledby="office-comparison-title">
      <div className="office-comparison-top">
        <div>
          <p className="eyebrow">{jobMessages.officeComparison.eyebrow}</p>
          <h2 id="office-comparison-title">{jobMessages.officeComparison.title}</h2>
          <p className="muted-text" style={{ margin: 0 }}>{jobMessages.officeComparison.description}</p>
        </div>

        <div className="office-view-tabs" role="group" aria-label={jobMessages.officeComparison.viewLabel}>
          <button
            type="button"
            className={viewMode === 'side-by-side' ? 'filter-pill filter-pill-active' : 'filter-pill'}
            onClick={() => setViewMode('side-by-side')}
          >
            {jobMessages.officeComparison.viewSideBySide}
          </button>
          <button
            type="button"
            className={viewMode === 'source' ? 'filter-pill filter-pill-active' : 'filter-pill'}
            onClick={() => setViewMode('source')}
          >
            {jobMessages.officeComparison.viewSource}
          </button>
          <button
            type="button"
            className={viewMode === 'result' ? 'filter-pill filter-pill-active' : 'filter-pill'}
            onClick={() => setViewMode('result')}
          >
            {jobMessages.officeComparison.viewResult}
          </button>
        </div>
      </div>

      <p className="office-comparison-warning" role="note">{fidelityWarning}</p>

      <dl className="office-comparison-metrics">
        <div><dt>{jobMessages.officeComparison.sourcePages}</dt><dd>{countLabel(sourcePageCount)}</dd></div>
        <div><dt>{jobMessages.officeComparison.resultPages}</dt><dd>{countLabel(resultPageCount)}</dd></div>
        <div><dt>{jobMessages.officeComparison.sourceTables}</dt><dd>{countLabel(sourceRuledTableCount)}</dd></div>
        <div><dt>{officeMetricLabel}</dt><dd>{countLabel(resultItemCount)}</dd></div>
      </dl>

      <div className={viewMode === 'side-by-side' ? 'office-comparison-grid' : 'office-comparison-grid office-comparison-grid-single'}>
        {viewMode !== 'result' && (
          <article className="office-pane">
            <h3>{jobMessages.officeComparison.sourcePdf}</h3>
            <PdfViewer
              fileUrl={`/api/files/${encodeURIComponent(input.id)}/preview`}
              fileName={input.name}
              pageCount={sourcePageCount}
            />
          </article>
        )}
        {viewMode !== 'source' && (
          <article className="office-pane">
            <h3>{jobMessages.officeComparison.resultPdf}</h3>
            <PdfViewer
              fileUrl={`/api/files/${encodeURIComponent(preview.id)}/preview`}
              fileName={output.name}
              pageCount={resultPageCount}
            />
          </article>
        )}
      </div>
    </section>
  );
}
