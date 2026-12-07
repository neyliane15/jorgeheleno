// Erro de API com status HTTP e código lido pelo frontend (`{error, code}`).
// Adaptadores (store/auth/nota) podem lançar ApiError para escolher a resposta;
// qualquer outro erro vira 500 `internal` no handler.
export class ApiError extends Error {
  constructor(status, code, message) {
    super(message || code);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

export const isApiError = (e) => e instanceof ApiError;
