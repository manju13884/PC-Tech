/** Assume invoiced units overlap planned units up to the smaller quantity. */
export function productionPlanningBalance(ordered: number, invoiced: number, planned: number): number {
  return Math.max(0, ordered - Math.max(0, invoiced, planned))
}
