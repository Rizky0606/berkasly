const EMPTY_OPTIONS = {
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
    }
];
const IMAGE_CONVERT_TOOL = {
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
const HEIC_TO_JPG_TOOL = {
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
const HEIC_TO_WEBP_TOOL = {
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
const IMAGE_TO_PDF_TOOL = {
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
const IMAGE_COMPRESS_TOOL = {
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
const IMAGE_STRIP_METADATA_TOOL = {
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
const IMAGE_RESIZE_TOOL = {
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
const PDF_COMPRESS_TOOL = {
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
const TARGET_SIZE_TOOL = {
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
const PDF_TARGET_SIZE_TOOL = {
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
const PDF_MERGE_TOOL = {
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
const PDF_SPLIT_TOOL = {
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
const PDF_EXTRACT_PAGES_TOOL = {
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
const PDF_ROTATE_TOOL = {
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
const PDF_REORDER_TOOL = {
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
const PDF_TO_IMAGES_TOOL = {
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
const ARCHIVE_ZIP_CREATE_TOOL = {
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
const ARCHIVE_ZIP_EXTRACT_TOOL = {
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
export const TOOL_CATALOG = [
    ...DOC_TO_PDF_TOOLS.map((tool) => ({
        ...tool,
        operation: 'doc.to_pdf',
        maxFiles: 10,
        maxUploadMb: 100,
        options: EMPTY_OPTIONS
    })),
    IMAGE_CONVERT_TOOL,
    HEIC_TO_JPG_TOOL,
    HEIC_TO_WEBP_TOOL,
    IMAGE_TO_PDF_TOOL,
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
    PDF_REORDER_TOOL,
    PDF_TO_IMAGES_TOOL,
    ARCHIVE_ZIP_CREATE_TOOL,
    ARCHIVE_ZIP_EXTRACT_TOOL
];
function isVisible(tool, capabilities) {
    return capabilities.heifEnabled !== false || (tool.slug !== 'heic-to-jpg' && tool.slug !== 'heic-to-webp');
}
export function getToolBySlug(slug, capabilities = {}) {
    return TOOL_CATALOG.find((tool) => tool.slug === slug && isVisible(tool, capabilities));
}
export function listTools(capabilities = {}) {
    return TOOL_CATALOG.filter((tool) => isVisible(tool, capabilities));
}
