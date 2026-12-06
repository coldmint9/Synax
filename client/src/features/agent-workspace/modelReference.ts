







export function modelDisplayName(model: string): string {
  const separator = model.indexOf("/");
  return separator < 0 ? model : model.slice(separator + 1);
}
