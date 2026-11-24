/**
 * Thrown by placeholder services that belong to a later phase.
 * Routes should catch this and return a `not_implemented` response.
 */
export class NotImplementedError extends Error {
  readonly operation: string;
  readonly plannedPhase: string;

  constructor(operation: string, plannedPhase: string) {
    super(`${operation} is not implemented yet (planned for ${plannedPhase}).`);
    this.name = "NotImplementedError";
    this.operation = operation;
    this.plannedPhase = plannedPhase;
  }
}
