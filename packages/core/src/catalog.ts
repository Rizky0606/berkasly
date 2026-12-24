import type { JobOperation } from './jobs/contracts.js';

export type ToolCategory = 'documents' | 'images' | 'pdf' | 'compression';
export type JsonSchemaPrimitive = 'string' | 'number' | 'integer' | 'boolean';

export interface JsonSchemaProperty {
  type: JsonSchemaPrimitive;
  title: string;
  description?: string;
  enum?: readonly (string | number)[];
  default?: string | number | boolean;
  minimum?: number;
  maximum?: number;
  showWhen?: { field: string; equals: string | number | boolean };
}

export interface ToolOptionsSchema {
  type: 'object';
  properties: Readonly<Record<string, JsonSchemaProperty>>;
  required?: readonly string[];
  additionalProperties: false;
}

export interface ToolDefinition {
  slug: string;
  category: ToolCategory;
  title: string;
  description: string;
  operation: JobOperation;
  accepts: readonly string[];
  extensions: readonly string[];
  maxFiles: number;
  maxUploadMb: number;
  options: ToolOptionsSchema;
}

export interface CatalogCapabilities {
  heifEnabled?: boolean;
  avifEnabled?: boolean;
}

const EMPTY_OPTIONS: ToolOptionsSchema = {
  type: 'object',
  properties: {},
  additionalProperties: false
};

const DOC_TO_PDF_TOOLS = [
  {
    slug: 'word-to-pdf',
    category: 'documents',
    title: 'Word ke PDF',
    description: 'Ubah dokumen DOCX menjadi PDF yang siap dibagikan.',
    accepts: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
    extensions: ['.docx']
  },
  {
    slug: 'excel-to-pdf',
    category: 'documents',
    title: 'Excel ke PDF',
    description: 'Ubah spreadsheet XLSX menjadi PDF dengan tata letak yang mudah dibaca.',
    accepts: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
    extensions: ['.xlsx']
  },
  {
    slug: 'powerpoint-to-pdf',
    category: 'documents',
    title: 'PowerPoint ke PDF',
    description: 'Ubah presentasi PPTX menjadi PDF untuk dibagikan atau diarsipkan.',
    accepts: ['application/vnd.openxmlformats-officedocument.presentationml.presentation'],
    extensions: ['.pptx']
  },
  {
    slug: 'text-to-pdf',
    category: 'documents',
    title: 'Teks ke PDF',
    description: 'Ubah file teks UTF-8 menjadi PDF tanpa mengubah file aslinya.',
    accepts: ['text/plain; charset=utf-8'],
    extensions: ['.txt']
  },
  {
    slug: 'odt-to-pdf',
    category: 'documents',
    title: 'OpenDocument Text ke PDF',
    description: 'Ubah dokumen ODT menjadi PDF tanpa mengubah file aslinya.',
    accepts: ['application/vnd.oasis.opendocument.text'],
    extensions: ['.odt']
  },
  {
    slug: 'ods-to-pdf',
    category: 'documents',
    title: 'OpenDocument Spreadsheet ke PDF',
    description: 'Ubah spreadsheet ODS menjadi PDF tanpa mengubah file aslinya.',
    accepts: ['application/vnd.oasis.opendocument.spreadsheet'],
    extensions: ['.ods']
  },
  {
    slug: 'odp-to-pdf',
    category: 'documents',
    title: 'OpenDocument Presentation ke PDF',
    description: 'Ubah presentasi ODP menjadi PDF tanpa mengubah file aslinya.',
    accepts: ['application/vnd.oasis.opendocument.presentation'],
    extensions: ['.odp']
  },
  {
    slug: 'rtf-to-pdf',
    category: 'documents',
    title: 'RTF ke PDF',
    description: 'Ubah dokumen Rich Text Format menjadi PDF tanpa mengubah file aslinya.',
    accepts: ['application/rtf'],
    extensions: ['.rtf']
  }
] as const;

const HTML_TO_PDF_TOOL: ToolDefinition = {
  slug: 'html-to-pdf',
  category: 'documents',
  title: 'HTML ke PDF',
  description: 'Ubah satu file HTML menjadi PDF tanpa memuat sumber daya jaringan.',
  operation: 'html.to_pdf',
  accepts: ['text/html'],
  extensions: ['.html', '.htm'],
  maxFiles: 1,
  maxUploadMb: 100,
  options: EMPTY_OPTIONS
};

const IMAGE_CONVERT_TOOL: ToolDefinition = {
  slug: 'convert-image',
  category: 'images',
  title: 'Konversi gambar',
  description: 'Ubah gambar JPEG, PNG, atau WEBP ke format lain tanpa mengubah file asli.',
  operation: 'image.convert',
  accepts: ['image/jpeg', 'image/png', 'image/webp'],
  extensions: ['.jpg', '.jpeg', '.png', '.webp'],
  maxFiles: 10,
  maxUploadMb: 100,
  options: {
    type: 'object',
    properties: {
      format: {
        type: 'string',
        title: 'Format keluaran',
        enum: ['jpeg', 'png', 'webp'],
        default: 'webp'
      },
      quality: {
        type: 'integer',
        title: 'Kualitas',
        description: 'Opsional, 1–100. Berlaku untuk JPEG dan WEBP.',
        minimum: 1,
        maximum: 100
      }
    },
    additionalProperties: false
  }
};

const HEIC_TO_JPG_TOOL: ToolDefinition = {
  slug: 'heic-to-jpg',
  category: 'images',
  title: 'HEIC ke JPG',
  description: 'Ubah foto HEIC/HEIF menjadi JPG dengan orientasi foto tetap benar.',
  operation: 'image.convert',
  accepts: ['image/heif'],
  extensions: ['.heic', '.heif'],
  maxFiles: 10,
  maxUploadMb: 100,
  options: {
    type: 'object',
    properties: {
      format: { type: 'string', title: 'Format keluaran', enum: ['jpeg'], default: 'jpeg' }
    },
    additionalProperties: false
  }
};

const HEIC_TO_WEBP_TOOL: ToolDefinition = {
  slug: 'heic-to-webp',
  category: 'images',
  title: 'HEIC ke WEBP',
  description: 'Ubah foto HEIC/HEIF menjadi WEBP dengan ukuran lebih efisien.',
  operation: 'image.convert',
  accepts: ['image/heif'],
  extensions: ['.heic', '.heif'],
  maxFiles: 10,
  maxUploadMb: 100,
  options: {
    type: 'object',
    properties: {
      format: { type: 'string', title: 'Format keluaran', enum: ['webp'], default: 'webp' },
      quality: { type: 'integer', title: 'Kualitas', description: 'Opsional, 1–100.', minimum: 1, maximum: 100 }
    },
    additionalProperties: false
  }
};

const SVG_TO_RASTER_TOOL: ToolDefinition = {
  slug: 'svg-to-raster',
  category: 'images',
  title: 'SVG ke PNG/WEBP',
  description: 'Rasterisasi SVG menjadi PNG atau WEBP dengan menghapus konten aktif dan referensi eksternal.',
  operation: 'image.svg_to_raster',
  accepts: ['image/svg+xml'],
  extensions: ['.svg'],
  maxFiles: 1,
  maxUploadMb: 2,
  options: {
    type: 'object',
    properties: {
      format: { type: 'string', title: 'Format keluaran', enum: ['png', 'webp'], default: 'png' }
    },
    additionalProperties: false
  }
};

const IMAGE_TO_PDF_TOOL: ToolDefinition = {
  slug: 'image-to-pdf',
  category: 'images',
  title: 'Gambar ke PDF',
  description: 'Gabungkan satu atau beberapa gambar menjadi PDF dengan satu halaman per gambar.',
  operation: 'image.to_pdf',
  accepts: ['image/jpeg', 'image/png', 'image/webp'],
  extensions: ['.jpg', '.jpeg', '.png', '.webp'],
  maxFiles: 10,
  maxUploadMb: 100,
  options: {
    type: 'object',
    properties: {
      pageSize: { type: 'string', title: 'Ukuran halaman', enum: ['A4', 'Letter', 'image'], default: 'A4' },
      margin: { type: 'integer', title: 'Margin (pt)', description: 'Batas tepi halaman dalam point, 0–1000.', minimum: 0, maximum: 1000, default: 0 }
    },
    additionalProperties: false
  }
};

const IMAGE_COMPRESS_TOOL: ToolDefinition = {
  slug: 'compress-image',
  category: 'compression',
  title: 'Kompres gambar',
  description: 'Kecilkan ukuran gambar JPEG, PNG, atau WEBP tanpa mengubah file asli.',
  operation: 'image.compress',
  accepts: ['image/jpeg', 'image/png', 'image/webp'],
  extensions: ['.jpg', '.jpeg', '.png', '.webp'],
  maxFiles: 10,
  maxUploadMb: 100,
  options: {
    type: 'object',
    properties: {
      format: {
        type: 'string',
        title: 'Format keluaran',
        enum: ['jpeg', 'png', 'webp'],
        default: 'webp'
      },
      quality: {
        type: 'integer',
        title: 'Kualitas',
        description: 'Opsional, 1–100. Berlaku untuk JPEG dan WEBP.',
        minimum: 1,
        maximum: 100
      },
      pngMode: {
        type: 'string',
        title: 'Mode PNG',
        description: 'Lossless mempertahankan piksel; palet memakai kuantisasi warna untuk file lebih kecil.',
        enum: ['lossless', 'palette'],
        default: 'lossless',
        showWhen: { field: 'format', equals: 'png' }
      }
    },
    additionalProperties: false
  }
};

const IMAGE_STRIP_METADATA_TOOL: ToolDefinition = {
  slug: 'strip-image-metadata',
  category: 'images',
  title: 'Hapus metadata gambar',
  description: 'Hapus EXIF, GPS, dan metadata lain dari JPEG, PNG, atau WEBP. GIF dan HEIC tetap utuh dengan peringatan karena belum dapat dibersihkan.',
  operation: 'image.strip_metadata',
  accepts: ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/heif'],
  extensions: ['.jpg', '.jpeg', '.png', '.webp', '.gif', '.heic'],
  maxFiles: 10,
  maxUploadMb: 100,
  options: EMPTY_OPTIONS
};

const IMAGE_RESIZE_TOOL: ToolDefinition = {
  slug: 'resize-image',
  category: 'images',
  title: 'Ubah ukuran gambar',
  description: 'Ubah dimensi gambar JPEG, PNG, atau WEBP dengan rasio aspek yang dapat dipertahankan.',
  operation: 'image.resize',
  accepts: ['image/jpeg', 'image/png', 'image/webp'],
  extensions: ['.jpg', '.jpeg', '.png', '.webp'],
  maxFiles: 10,
  maxUploadMb: 100,
  options: {
    type: 'object',
    properties: {
      mode: {
        type: 'string',
        title: 'Mode ukuran',
        enum: ['dimensions', 'percentage'],
        default: 'percentage'
      },
      width: {
        type: 'integer',
        title: 'Lebar (px)',
        description: 'Isi lebar atau tinggi saja bila rasio aspek dipertahankan.',
        minimum: 1,
        showWhen: { field: 'mode', equals: 'dimensions' }
      },
      height: {
        type: 'integer',
        title: 'Tinggi (px)',
        description: 'Isi tinggi atau lebar saja bila rasio aspek dipertahankan.',
        minimum: 1,
        showWhen: { field: 'mode', equals: 'dimensions' }
      },
      percentage: {
        type: 'number',
        title: 'Persentase ukuran',
        description: '100% mempertahankan ukuran asli; maksimum 1.000%.',
        minimum: 1,
        maximum: 1000,
        default: 100,
        showWhen: { field: 'mode', equals: 'percentage' }
      },
      preserveAspectRatio: {
        type: 'boolean',
        title: 'Pertahankan rasio aspek',
        default: true
      },
      fit: {
        type: 'string',
        title: 'Cara menyesuaikan',
        description: 'Inside memasukkan seluruh gambar; cover memenuhi kotak dan dapat memotong gambar.',
        enum: ['inside', 'cover'],
        default: 'inside'
      }
    },
    additionalProperties: false
  }
};

const PDF_COMPRESS_TOOL: ToolDefinition = {
  slug: 'compress-pdf',
  category: 'pdf',
  title: 'Kompres PDF',
  description: 'Kecilkan ukuran PDF dengan Ghostscript tanpa mengubah file asli.',
  operation: 'pdf.compress',
  accepts: ['application/pdf'],
  extensions: ['.pdf'],
  maxFiles: 1,
  maxUploadMb: 100,
  options: {
    type: 'object',
    properties: {
      preset: {
        type: 'string',
        title: 'Preset kualitas',
        description: 'Extreme paling kecil dengan kualitas turun; Recommended seimbang; High mempertahankan kualitas lebih tinggi.',
        enum: ['extreme', 'recommended', 'high', 'custom'],
        default: 'recommended'
      },
      dpi: {
        type: 'integer',
        title: 'DPI custom',
        description: 'Resolusi gambar 50–300 DPI. Hanya digunakan pada preset custom.',
        minimum: 50,
        maximum: 300,
        showWhen: { field: 'preset', equals: 'custom' }
      }
    },
    required: ['preset'],
    additionalProperties: false
  }
};

const TARGET_SIZE_TOOL: ToolDefinition = {
  slug: 'compress-target-size',
  category: 'compression',
  title: 'Kompres ke ukuran target',
  description: 'Kompres JPEG, PNG, atau WEBP hingga mendekati ukuran target dengan kualitas terbaik yang masih memenuhi batas.',
  operation: 'compress.target_size',
  accepts: ['image/jpeg', 'image/png', 'image/webp'],
  extensions: ['.jpg', '.jpeg', '.png', '.webp'],
  maxFiles: 1,
  maxUploadMb: 100,
  options: {
    type: 'object',
    properties: {
      targetBytes: {
        type: 'integer',
        title: 'Ukuran target (byte)',
        description: 'Ukuran maksimum hasil dalam byte.',
        minimum: 1
      },
      minQuality: {
        type: 'integer',
        title: 'Kualitas minimum',
        description: 'Batas kualitas terendah untuk pencarian JPEG/WEBP.',
        minimum: 1,
        maximum: 85,
        default: 40
      }
    },
    required: ['targetBytes'],
    additionalProperties: false
  }
};

const PDF_TARGET_SIZE_TOOL: ToolDefinition = {
  slug: 'compress-pdf-target-size',
  category: 'compression',
  title: 'Kompres PDF ke ukuran target',
  description: 'Kompres PDF bertahap hingga mencapai ukuran target tanpa mengubah file asli.',
  operation: 'compress.target_size',
  accepts: ['application/pdf'],
  extensions: ['.pdf'],
  maxFiles: 1,
  maxUploadMb: 100,
  options: {
    type: 'object',
    properties: {
      targetBytes: {
        type: 'integer',
        title: 'Ukuran target (byte)',
        description: 'Masukkan ukuran maksimum hasil dalam byte.',
        minimum: 1
      },
      maxAttempts: {
        type: 'integer',
        title: 'Maksimal percobaan',
        description: 'Batas kandidat kompresi, 1–8.',
        minimum: 1,
        maximum: 8,
        default: 8
      }
    },
    required: ['targetBytes'],
    additionalProperties: false
  }
};

const PDF_MERGE_TOOL: ToolDefinition = {
  slug: 'merge-pdf',
  category: 'pdf',
  title: 'Gabungkan PDF',
  description: 'Gabungkan 2–10 PDF sesuai urutan file yang kamu pilih.',
  operation: 'pdf.merge',
  accepts: ['application/pdf'],
  extensions: ['.pdf'],
  maxFiles: 10,
  maxUploadMb: 100,
  options: EMPTY_OPTIONS
};

const PDF_SPLIT_TOOL: ToolDefinition = {
  slug: 'split-pdf',
  category: 'pdf',
  title: 'Pisahkan PDF',
  description: 'Pisahkan PDF menjadi beberapa halaman atau kelompok halaman dalam ZIP.',
  operation: 'pdf.split',
  accepts: ['application/pdf'],
  extensions: ['.pdf'],
  maxFiles: 1,
  maxUploadMb: 100,
  options: {
    type: 'object',
    properties: {
      mode: {
        type: 'string',
        title: 'Mode pemisahan',
        enum: ['ranges', 'every_n', 'each_page'],
        default: 'ranges'
      },
      ranges: {
        type: 'string',
        title: 'Rentang halaman',
        description: 'Contoh: 1-3,7. Satu rentang menjadi satu file PDF.',
        default: '1',
        showWhen: { field: 'mode', equals: 'ranges' }
      },
      n: {
        type: 'integer',
        title: 'Jumlah halaman per file',
        description: 'Setiap output berisi maksimal jumlah halaman ini.',
        minimum: 1,
        showWhen: { field: 'mode', equals: 'every_n' }
      }
    },
    additionalProperties: false
  }
};

const PDF_EXTRACT_PAGES_TOOL: ToolDefinition = {
  slug: 'extract-pdf-pages',
  category: 'pdf',
  title: 'Ambil halaman PDF',
  description: 'Ambil halaman tertentu dari PDF menjadi satu file baru.',
  operation: 'pdf.extract_pages',
  accepts: ['application/pdf'],
  extensions: ['.pdf'],
  maxFiles: 1,
  maxUploadMb: 100,
  options: {
    type: 'object',
    properties: {
      ranges: {
        type: 'string',
        title: 'Rentang halaman',
        description: 'Contoh: 1-3,7.',
      }
    },
    required: ['ranges'],
    additionalProperties: false
  }
};

const PDF_ROTATE_TOOL: ToolDefinition = {
  slug: 'rotate-pdf',
  category: 'pdf',
  title: 'Putar halaman PDF',
  description: 'Putar semua atau sebagian halaman PDF tanpa mengubah file asli.',
  operation: 'pdf.rotate',
  accepts: ['application/pdf'],
  extensions: ['.pdf'],
  maxFiles: 1,
  maxUploadMb: 100,
  options: {
    type: 'object',
    properties: {
      angle: {
        type: 'integer',
        title: 'Sudut rotasi',
        enum: [90, 180, 270],
        default: 90
      },
      ranges: {
        type: 'string',
        title: 'Halaman',
        description: 'Isi all untuk semua halaman, atau contoh 1-3,7.',
        default: 'all'
      }
    },
    required: ['angle'],
    additionalProperties: false
  }
};

const PDF_WATERMARK_TOOL: ToolDefinition = {
  slug: 'watermark-pdf',
  category: 'pdf',
  title: 'Watermark PDF',
  description: 'Tambahkan teks watermark pada semua atau halaman tertentu tanpa mengubah file asli.',
  operation: 'pdf.watermark',
  accepts: ['application/pdf'],
  extensions: ['.pdf'],
  maxFiles: 1,
  maxUploadMb: 100,
  options: {
    type: 'object',
    properties: {
      text: { type: 'string', title: 'Teks watermark', description: 'Maksimal 200 karakter; font Helvetica bawaan PDF membatasi karakter ke WinAnsi.', default: 'CONFIDENTIAL' },
      position: { type: 'string', title: 'Posisi', enum: ['center', 'top-left', 'top-center', 'top-right', 'middle-left', 'middle-right', 'bottom-left', 'bottom-center', 'bottom-right'], default: 'center' },
      opacity: { type: 'number', title: 'Opasitas', description: 'Nilai 0–1.', minimum: 0, maximum: 1, default: 0.25 },
      rotation: { type: 'integer', title: 'Rotasi (derajat)', description: 'Nilai -180 hingga 180.', minimum: -180, maximum: 180, default: 0 },
      ranges: { type: 'string', title: 'Halaman', description: 'Isi all untuk semua halaman, atau contoh 1,3-4.', default: 'all' }
    },
    required: ['text'],
    additionalProperties: false
  }
};

const PDF_REORDER_TOOL: ToolDefinition = {
  slug: 'reorder-pdf',
  category: 'pdf',
  title: 'Urutkan halaman PDF',
  description: 'Susun ulang, hapus, dan putar halaman PDF sebelum membuat file baru.',
  operation: 'pdf.reorder',
  accepts: ['application/pdf'],
  extensions: ['.pdf'],
  maxFiles: 1,
  maxUploadMb: 100,
  options: EMPTY_OPTIONS
};

const PDF_OCR_TOOL: ToolDefinition = {
  slug: 'ocr-pdf',
  category: 'pdf',
  title: 'Jadikan PDF dapat dicari',
  description: 'Tambahkan lapisan teks OCR ke PDF hasil pindai dalam bahasa Indonesia, Inggris, atau keduanya.',
  operation: 'pdf.ocr',
  accepts: ['application/pdf'],
  extensions: ['.pdf'],
  maxFiles: 1,
  maxUploadMb: 100,
  options: {
    type: 'object',
    properties: {
      language: {
        type: 'string',
        title: 'Bahasa OCR',
        description: 'Pilih bahasa teks pada dokumen. PDF hingga 50 halaman per job.',
        enum: ['ind+eng', 'ind', 'eng'],
        default: 'ind+eng'
      }
    },
    additionalProperties: false
  }
};

const PDF_TO_DOCX_TOOL: ToolDefinition = {
  slug: 'pdf-to-docx',
  category: 'pdf',
  title: 'PDF ke Word',
  description: 'Konversi PDF menjadi DOCX. Tata letak dan isi mungkin berbeda dari sumber.',
  operation: 'pdf.to_docx',
  accepts: ['application/pdf'],
  extensions: ['.pdf'],
  maxFiles: 1,
  maxUploadMb: 100,
  options: EMPTY_OPTIONS
};

const PDF_TO_TXT_TOOL: ToolDefinition = {
  slug: 'pdf-to-txt',
  category: 'pdf',
  title: 'PDF ke teks',
  description: 'Ekstrak teks dari PDF; dokumen hasil pindai mungkin perlu OCR.',
  operation: 'pdf.to_txt',
  accepts: ['application/pdf'],
  extensions: ['.pdf'],
  maxFiles: 1,
  maxUploadMb: 100,
  options: {
    type: 'object',
    properties: {
      preserveLayout: { type: 'boolean', title: 'Pertahankan tata letak', default: false }
    },
    additionalProperties: false
  }
};

const PDF_TO_XLSX_TOOL: ToolDefinition = {
  slug: 'pdf-to-xlsx',
  category: 'pdf',
  title: 'PDF ke Excel',
  description: 'Ekstrak tabel bergaris dari PDF ke XLSX. Hasil ekstraksi mungkin berbeda dari sumber.',
  operation: 'pdf.to_xlsx',
  accepts: ['application/pdf'],
  extensions: ['.pdf'],
  maxFiles: 1,
  maxUploadMb: 100,
  options: EMPTY_OPTIONS
};

const PDF_PROTECT_TOOL: ToolDefinition = {
  slug: 'protect-pdf', category: 'pdf', title: 'Lindungi PDF',
  description: 'Lindungi satu PDF dengan password dan pilih izin penggunaannya.',
  operation: 'pdf.protect', accepts: ['application/pdf'], extensions: ['.pdf'], maxFiles: 1, maxUploadMb: 100,
  options: { type: 'object', properties: {
    allowPrinting: { type: 'boolean', title: 'Izinkan pencetakan', default: true },
    allowModifications: { type: 'boolean', title: 'Izinkan perubahan', default: true },
    allowCopying: { type: 'boolean', title: 'Izinkan salin teks dan gambar', default: true }
  }, additionalProperties: false }
};

const PDF_UNLOCK_TOOL: ToolDefinition = {
  slug: 'unlock-pdf', category: 'pdf', title: 'Buka proteksi PDF',
  description: 'Hapus proteksi password dari satu PDF.',
  operation: 'pdf.unlock', accepts: ['application/pdf'], extensions: ['.pdf'], maxFiles: 1, maxUploadMb: 100,
  options: EMPTY_OPTIONS
};

const PDF_TO_IMAGES_TOOL: ToolDefinition = {
  slug: 'pdf-to-images',
  category: 'pdf',
  title: 'Ubah PDF menjadi gambar',
  description: 'Render halaman PDF menjadi PNG atau JPG dan unduh semuanya dalam ZIP.',
  operation: 'pdf.to_images',
  accepts: ['application/pdf'],
  extensions: ['.pdf'],
  maxFiles: 1,
  maxUploadMb: 100,
  options: {
    type: 'object',
    properties: {
      format: { type: 'string', title: 'Format gambar', enum: ['png', 'jpeg'], default: 'png' },
      dpi: { type: 'integer', title: 'Resolusi (DPI)', description: 'Nilai antara 72 dan 300.', minimum: 72, maximum: 300, default: 150 },
      ranges: { type: 'string', title: 'Rentang halaman', description: 'Opsional, contoh: 1-3,7.' }
    },
    additionalProperties: false
  }
};
const ARCHIVE_ZIP_CREATE_TOOL: ToolDefinition = {
  slug: 'create-zip',
  category: 'compression',
  title: 'Buat ZIP',
  description: 'Gabungkan satu atau beberapa file menjadi ZIP.',
  operation: 'archive.zip_create',
  accepts: ['*'],
  extensions: [],
  maxFiles: 100,
  maxUploadMb: 100,
  options: { type: 'object', properties: { level: { type: 'integer', title: 'Level kompresi', minimum: 0, maximum: 9, default: 6 } }, additionalProperties: false }
};

const ARCHIVE_ZIP_EXTRACT_TOOL: ToolDefinition = {
  slug: 'extract-zip',
  category: 'compression',
  title: 'Ekstrak ZIP',
  description: 'Ekstrak isi ZIP dengan pemeriksaan keamanan dan batas ukuran.',
  operation: 'archive.zip_extract',
  accepts: ['application/zip'],
  extensions: ['.zip'],
  maxFiles: 1,
  maxUploadMb: 100,
  options: EMPTY_OPTIONS
};

export const TOOL_CATALOG: readonly ToolDefinition[] = [
  ...DOC_TO_PDF_TOOLS.map((tool) => ({
    ...tool,
    operation: 'doc.to_pdf' as const,
    maxFiles: 10,
    maxUploadMb: 100,
    options: EMPTY_OPTIONS
  })),
  HTML_TO_PDF_TOOL,
  IMAGE_CONVERT_TOOL,
  HEIC_TO_JPG_TOOL,
  HEIC_TO_WEBP_TOOL,
  IMAGE_TO_PDF_TOOL,
  SVG_TO_RASTER_TOOL,
  IMAGE_RESIZE_TOOL,
  IMAGE_COMPRESS_TOOL,
  IMAGE_STRIP_METADATA_TOOL,
  PDF_COMPRESS_TOOL,
  TARGET_SIZE_TOOL,
  PDF_TARGET_SIZE_TOOL,
  PDF_MERGE_TOOL,
  PDF_SPLIT_TOOL,
  PDF_EXTRACT_PAGES_TOOL,
  PDF_ROTATE_TOOL,
  PDF_WATERMARK_TOOL,
  PDF_REORDER_TOOL,
  PDF_TO_IMAGES_TOOL,
  PDF_PROTECT_TOOL,
  PDF_UNLOCK_TOOL,
  PDF_OCR_TOOL,
  PDF_TO_DOCX_TOOL,
  PDF_TO_XLSX_TOOL,
  PDF_TO_TXT_TOOL,
  ARCHIVE_ZIP_CREATE_TOOL,
  ARCHIVE_ZIP_EXTRACT_TOOL
];

function isVisible(tool: ToolDefinition, capabilities: CatalogCapabilities): boolean {
  return capabilities.heifEnabled !== false || (tool.slug !== 'heic-to-jpg' && tool.slug !== 'heic-to-webp');
}

function withCapabilities(tool: ToolDefinition, capabilities: CatalogCapabilities): ToolDefinition {
  if (tool.slug !== 'convert-image' || capabilities.avifEnabled !== true) return tool;
  const format = tool.options.properties.format;
  if (format === undefined) return tool;
  return {
    ...tool,
    accepts: [...tool.accepts, 'image/avif'],
    extensions: [...tool.extensions, '.avif'],
    options: {
      ...tool.options,
      properties: { ...tool.options.properties, format: { ...format, enum: [...(format.enum ?? []), 'avif'] } }
    }
  };
}

export function getToolBySlug(slug: string, capabilities: CatalogCapabilities = {}): ToolDefinition | undefined {
  const tool = TOOL_CATALOG.find((candidate) => candidate.slug === slug && isVisible(candidate, capabilities));
  return tool === undefined ? undefined : withCapabilities(tool, capabilities);
}

export function listTools(capabilities: CatalogCapabilities = {}): readonly ToolDefinition[] {
  return TOOL_CATALOG.filter((tool) => isVisible(tool, capabilities)).map((tool) => withCapabilities(tool, capabilities));
}
