export function pdfPageLimit(operation: string, configuredMaxPages: number): number {
  switch (operation) {
    case 'pdf.ocr':
    case 'pdf.to_docx':
    case 'pdf.to_xlsx':
      return Math.min(configuredMaxPages, 50);
    default:
      return configuredMaxPages;
  }
}
