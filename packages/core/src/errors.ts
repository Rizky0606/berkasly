export const ErrorCode = {
  UNSUPPORTED_FORMAT: 'UNSUPPORTED_FORMAT',
  UNSUPPORTED_OPERATION: 'UNSUPPORTED_OPERATION',
  TYPE_MISMATCH: 'TYPE_MISMATCH',
  FILE_TOO_LARGE: 'FILE_TOO_LARGE',
  RESOURCE_LIMIT: 'RESOURCE_LIMIT',
  TOO_MANY_FILES: 'TOO_MANY_FILES',
  CORRUPT_FILE: 'CORRUPT_FILE',
  PASSWORD_PROTECTED: 'PASSWORD_PROTECTED',
  INVALID_PASSWORD: 'INVALID_PASSWORD',
  SECRET_UNAVAILABLE: 'SECRET_UNAVAILABLE',
  ENGINE_UNAVAILABLE: 'ENGINE_UNAVAILABLE',
  ENGINE_TIMEOUT: 'ENGINE_TIMEOUT',
  ENGINE_FAILED: 'ENGINE_FAILED',
  OUTPUT_INVALID: 'OUTPUT_INVALID',
  STORAGE_MISSING: 'STORAGE_MISSING',
  INSUFFICIENT_STORAGE: 'INSUFFICIENT_STORAGE',
  CANCELLED: 'CANCELLED',
  NOT_FOUND: 'NOT_FOUND',
  CONFLICT: 'CONFLICT',
  UNAUTHORIZED: 'UNAUTHORIZED',
  FORBIDDEN: 'FORBIDDEN',
  RATE_LIMITED: 'RATE_LIMITED',
  VALIDATION_FAILED: 'VALIDATION_FAILED',
  INTERNAL: 'INTERNAL'
} as const;

export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];

export const ERROR_MESSAGES: Readonly<Record<ErrorCode, string>> = {
  UNSUPPORTED_FORMAT: 'Format atau jenis file ini tidak didukung oleh operasi yang dipilih.',
  UNSUPPORTED_OPERATION: 'Operasi ini tidak tersedia.',
  TYPE_MISMATCH: 'Format file tidak cocok dengan operasi yang dipilih.',
  FILE_TOO_LARGE: 'Ukuran file melebihi batas yang diizinkan.',
  RESOURCE_LIMIT: 'Batas ukuran, dimensi, halaman, atau sumber daya proses terlampaui.',
  TOO_MANY_FILES: 'Jumlah file melebihi batas yang diizinkan.',
  CORRUPT_FILE: 'File tidak dapat dibaca. Pastikan file tidak rusak.',
  PASSWORD_PROTECTED: 'File ini dilindungi password. Buka proteksinya terlebih dahulu.',
  INVALID_PASSWORD: 'Password PDF salah atau tidak dapat digunakan.',
  SECRET_UNAVAILABLE: 'Password tidak tersedia. Buat pekerjaan baru dan masukkan password kembali.',
  ENGINE_UNAVAILABLE: 'Engine pemrosesan tidak tersedia. Coba lagi nanti.',
  ENGINE_TIMEOUT: 'Proses melewati batas waktu dan dihentikan.',
  ENGINE_FAILED: 'Engine gagal memproses file. Periksa file dan coba lagi nanti.',
  OUTPUT_INVALID: 'Hasil proses tidak valid.',
  STORAGE_MISSING: 'File sumber tidak lagi tersedia di penyimpanan.',
  INSUFFICIENT_STORAGE: 'Ruang penyimpanan server tidak mencukupi.',
  CANCELLED: 'Pekerjaan dibatalkan.',
  NOT_FOUND: 'File atau job tidak ditemukan.',
  CONFLICT: 'Status job berubah. Muat ulang lalu coba lagi.',
  UNAUTHORIZED: 'Sesi tidak valid atau sudah berakhir.',
  FORBIDDEN: 'Akses ditolak.',
  RATE_LIMITED: 'Terlalu banyak permintaan. Coba lagi nanti.',
  VALIDATION_FAILED: 'Data yang dikirim tidak valid.',
  INTERNAL: 'Terjadi kesalahan internal.'
};

export type RetrySafety = 'safe' | 'not_safe' | 'conditional';

export interface ActionableErrorGuidance {
  message: string;
  suggestedAction: string;
  retrySafety: RetrySafety;
  retrySafetyMessage: string;
}

export const ACTIONABLE_ERROR_GUIDANCE: Readonly<Record<
  'UNSUPPORTED_FORMAT' | 'TYPE_MISMATCH' | 'FILE_TOO_LARGE' | 'ENGINE_TIMEOUT' | 'ENGINE_FAILED' | 'RESOURCE_LIMIT' | 'OUTPUT_INVALID' | 'STORAGE_MISSING',
  ActionableErrorGuidance
>> = {
  UNSUPPORTED_FORMAT: {
    message: ERROR_MESSAGES.UNSUPPORTED_FORMAT,
    suggestedAction: 'Pilih operasi yang sesuai dengan file atau ubah file ke format yang didukung.',
    retrySafety: 'safe',
    retrySafetyMessage: 'Aman untuk data: pekerjaan memproses salinan dan tidak mengubah file sumber. Namun, format atau operasi yang tidak didukung tidak akan berubah; perbaiki pilihan terlebih dahulu.'
  },
  TYPE_MISMATCH: {
    message: ERROR_MESSAGES.TYPE_MISMATCH,
    suggestedAction: 'Pilih file dengan format input yang sesuai lalu buat pekerjaan baru.',
    retrySafety: 'safe',
    retrySafetyMessage: 'Aman untuk data: pekerjaan tidak mengubah file sumber. Namun, ketidakcocokan input tidak akan berubah; pilih file yang sesuai terlebih dahulu.'
  },
  FILE_TOO_LARGE: {
    message: ERROR_MESSAGES.FILE_TOO_LARGE,
    suggestedAction: 'Kecilkan file atau bagi menjadi beberapa file sebelum memulai pekerjaan baru.',
    retrySafety: 'safe',
    retrySafetyMessage: 'Aman untuk data: pekerjaan tidak mengubah file sumber. Batas ukuran tidak akan berubah; kecilkan file terlebih dahulu.'
  },
  ENGINE_TIMEOUT: {
    message: ERROR_MESSAGES.ENGINE_TIMEOUT,
    suggestedAction: 'Coba file yang lebih kecil atau sederhana; input yang sama dapat kembali melewati batas waktu.',
    retrySafety: 'safe',
    retrySafetyMessage: 'Aman untuk data: mengulang tidak mengubah file sumber. Waktu proses yang terlampaui mungkin tetap terulang.'
  },
  ENGINE_FAILED: {
    message: ERROR_MESSAGES.ENGINE_FAILED,
    suggestedAction: 'Periksa file dan opsi. Jika masalah berlanjut, coba lagi nanti atau gunakan file lain.',
    retrySafety: 'safe',
    retrySafetyMessage: 'Aman untuk data: pekerjaan tidak mengubah file sumber. Penyebab deterministik tidak akan hilang tanpa memperbaiki file atau opsi terlebih dahulu.'
  },
  RESOURCE_LIMIT: {
    message: ERROR_MESSAGES.RESOURCE_LIMIT,
    suggestedAction: 'Kurangi ukuran, dimensi, jumlah halaman, atau jumlah file lalu buat pekerjaan baru.',
    retrySafety: 'safe',
    retrySafetyMessage: 'Aman untuk data: pekerjaan tidak mengubah file sumber. Batas yang sama tetap berlaku; kurangi input atau jumlah sumber terlebih dahulu.'
  },
  OUTPUT_INVALID: {
    message: ERROR_MESSAGES.OUTPUT_INVALID,
    suggestedAction: 'Coba file sumber lain atau pilih operasi lain; mengulangi input yang sama biasanya tidak membantu.',
    retrySafety: 'safe',
    retrySafetyMessage: 'Aman untuk data: pekerjaan tidak mengubah file sumber. Hasil tidak valid sebelumnya mungkin terulang; perbaiki input atau pilih operasi lain terlebih dahulu.'
  },
  STORAGE_MISSING: {
    message: ERROR_MESSAGES.STORAGE_MISSING,
    suggestedAction: 'Unggah ulang file sumber atau pulihkan file dari cadangan sebelum membuat pekerjaan baru.',
    retrySafety: 'conditional',
    retrySafetyMessage: 'Pengulangan hanya dapat berjalan setelah file sumber dipulihkan atau diunggah ulang. Saat dijalankan, pekerjaan tidak mengubah file sumber.'
  }
};

export const ENGINE_UNAVAILABLE_GUIDANCE: ActionableErrorGuidance = {
  message: ERROR_MESSAGES.ENGINE_UNAVAILABLE,
  suggestedAction: 'Tunggu hingga layanan pemrosesan tersedia kembali, lalu coba pekerjaan lagi.',
  retrySafety: 'safe',
  retrySafetyMessage: 'Aman untuk data: mengulang tidak mengubah file sumber. Tunggu engine tersedia agar percobaan ulang dapat dijalankan.'
};

const SPECIAL_ERROR_GUIDANCE: Partial<Record<ErrorCode, ActionableErrorGuidance>> = {
  ENGINE_UNAVAILABLE: ENGINE_UNAVAILABLE_GUIDANCE,
  TOO_MANY_FILES: {
    message: ERROR_MESSAGES.TOO_MANY_FILES,
    suggestedAction: 'Kurangi jumlah file dalam pekerjaan lalu buat pekerjaan baru.',
    retrySafety: 'safe',
    retrySafetyMessage: 'Aman untuk data: pekerjaan tidak mengubah file sumber. Batas jumlah file tidak akan berubah; kurangi jumlah input terlebih dahulu.'
  },
  CORRUPT_FILE: {
    message: ERROR_MESSAGES.CORRUPT_FILE,
    suggestedAction: 'Periksa file atau unggah salinan baru sebelum membuat pekerjaan lain.',
    retrySafety: 'safe',
    retrySafetyMessage: 'Aman untuk data: pekerjaan tidak mengubah file sumber. Kerusakan file yang sama dapat kembali menggagalkan proses; periksa atau unggah ulang file terlebih dahulu.'
  },
  PASSWORD_PROTECTED: {
    message: ERROR_MESSAGES.PASSWORD_PROTECTED,
    suggestedAction: 'Buka proteksi file atau pilih operasi yang mendukung file berpassword.',
    retrySafety: 'safe',
    retrySafetyMessage: 'Aman untuk data: pekerjaan tidak mengubah file sumber. Proteksi yang sama tetap berlaku; buka proteksi atau pilih operasi yang sesuai terlebih dahulu.'
  },
  INVALID_PASSWORD: {
    message: ERROR_MESSAGES.INVALID_PASSWORD,
    suggestedAction: 'Periksa password lalu buat pekerjaan baru dengan password yang benar.',
    retrySafety: 'safe',
    retrySafetyMessage: 'Aman untuk data: pekerjaan tidak mengubah file sumber. Password yang sama kemungkinan tetap gagal; periksa password terlebih dahulu.'
  },
  SECRET_UNAVAILABLE: {
    message: ERROR_MESSAGES.SECRET_UNAVAILABLE,
    suggestedAction: 'Buat pekerjaan baru dan masukkan password kembali.',
    retrySafety: 'conditional',
    retrySafetyMessage: 'Pengulangan memerlukan pekerjaan baru dengan password yang dimasukkan kembali. Pekerjaan tidak mengubah file sumber.'
  },
  INSUFFICIENT_STORAGE: {
    message: ERROR_MESSAGES.INSUFFICIENT_STORAGE,
    suggestedAction: 'Tunggu hingga ruang penyimpanan server tersedia sebelum mengirim pekerjaan baru.',
    retrySafety: 'safe',
    retrySafetyMessage: 'Aman untuk data: pekerjaan tidak mengubah file sumber. Tunggu hingga ruang server tersedia; kondisi ini tidak akan diperbaiki dengan mengulang.'
  }
};

const DEFAULT_ERROR_GUIDANCE: Omit<ActionableErrorGuidance, 'message'> = {
  suggestedAction: 'Periksa file dan opsi terlebih dahulu. Membuat ulang pekerjaan tidak mengubah input yang disimpan.',
  retrySafety: 'conditional',
  retrySafetyMessage: 'Mengulang tidak mengubah file sumber, tetapi penyebab yang belum diperbaiki dapat tetap menggagalkan proses.'
};

export function errorGuidance(code: ErrorCode): ActionableErrorGuidance {
  const actionable = ACTIONABLE_ERROR_GUIDANCE[code as keyof typeof ACTIONABLE_ERROR_GUIDANCE];
  if (actionable !== undefined) return actionable;
  const specialized = SPECIAL_ERROR_GUIDANCE[code];
  return specialized ?? { ...DEFAULT_ERROR_GUIDANCE, message: ERROR_MESSAGES[code] };
}

const LEGACY_ERROR_CODE_MAP: Readonly<Record<string, ErrorCode>> = {
  UNSUPPORTED_TYPE: ErrorCode.UNSUPPORTED_FORMAT,
  TOO_MANY_FILES: ErrorCode.TOO_MANY_FILES,
  TOO_MANY_PAGES: ErrorCode.RESOURCE_LIMIT,
  IMAGE_TOO_LARGE: ErrorCode.RESOURCE_LIMIT,
  TIMEOUT: ErrorCode.ENGINE_TIMEOUT,
  ENGINE_UNAVAILABLE: ErrorCode.ENGINE_UNAVAILABLE,
  INSUFFICIENT_STORAGE: ErrorCode.INSUFFICIENT_STORAGE
};

export function normalizeErrorCode(code: string): ErrorCode {
  if (Object.hasOwn(LEGACY_ERROR_CODE_MAP, code)) return LEGACY_ERROR_CODE_MAP[code]!;
  return (Object.values(ErrorCode) as string[]).includes(code) ? code as ErrorCode : ErrorCode.INTERNAL;
}

export interface AppErrorOptions {
  cause?: unknown;
  details?: Record<string, unknown>;
}

export interface ErrorPayload {
  error: {
    code: ErrorCode;
    message: string;
    suggestedAction: string;
    retrySafety: RetrySafety;
    retrySafetyMessage: string;
    details?: Record<string, unknown>;
  };
}

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly details?: Record<string, unknown>;

  constructor(code: ErrorCode, userMessage: string, options: AppErrorOptions = {}) {
    super(userMessage, { cause: options.cause });
    this.name = 'AppError';
    this.code = code;
    this.details = options.details;
  }
}

export function isAppError(error: unknown): error is AppError {
  if (error instanceof AppError) return true;
  if (typeof error !== 'object' || error === null) return false;
  const candidate = error as { code?: unknown; message?: unknown };
  return typeof candidate.message === 'string'
    && typeof candidate.code === 'string'
    && Object.values(ErrorCode).includes(candidate.code as ErrorCode);
}

export function toAppError(error: unknown): AppError {
  if (isAppError(error)) {
    return error;
  }

  return new AppError(ErrorCode.INTERNAL, ERROR_MESSAGES[ErrorCode.INTERNAL], { cause: error });
}

export function toErrorPayload(error: unknown): ErrorPayload {
  const appError = toAppError(error);
  const canonicalMessage = appError.code in ACTIONABLE_ERROR_GUIDANCE || appError.code === ErrorCode.ENGINE_UNAVAILABLE
    ? ERROR_MESSAGES[appError.code]
    : appError.message;
  const payload: ErrorPayload = {
    error: {
      code: appError.code,
      ...errorGuidance(appError.code),
      message: canonicalMessage
    }
  };

  if (appError.details !== undefined) {
    payload.error.details = appError.details;
  }

  return payload;
}
