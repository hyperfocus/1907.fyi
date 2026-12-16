/** Production builds hide drafts. Local dev still shows them with a banner. */
export function isVisible(draft: boolean, prod: boolean): boolean {
  return !prod || !draft;
}
