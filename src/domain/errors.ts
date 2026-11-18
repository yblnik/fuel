export class DomainError extends Error {
  constructor(readonly code: 'not_found' | 'invalid_input' | 'conflict', message: string) {
    super(message);
    this.name = 'DomainError';
  }
}
