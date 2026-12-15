/** Thrown when a policy cannot be reflected into an exact json-rules condition without checking records. */
export class ReflectionRefusal extends Error {
  override name = 'ReflectionRefusal';

  constructor(
    readonly path: string,
    readonly reason: string,
  ) {
    super(`${path}: ${reason}`);
  }
}
