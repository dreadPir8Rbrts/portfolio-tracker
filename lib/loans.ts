import { z } from "zod";
import { cents, date, ids, PersonId } from "./model";
export const loanSchema = z
  .object({
    id: z.string().uuid(),
    borrower: z.string().trim().min(1).max(200),
    owner_a: z.enum(ids),
    owner_b: z.enum(ids),
    notes: z.string().max(5000).default(""),
  })
  .refine((l) => l.owner_a !== l.owner_b, "Choose two different owners");
export const loanMovementSchema = z.object({
  id: z.string().uuid(),
  loan_id: z.string().uuid(),
  kind: z.enum(["advance", "repayment"]),
  occurred_on: date,
  amount_cents: cents.positive(),
  person_id: z.enum(ids),
  notes: z.string().trim().min(1).max(5000),
});
export const loanRequestSchema = z.object({
  loan: loanSchema.nullable(),
  movement: loanMovementSchema,
});
export type Loan = z.infer<typeof loanSchema>;
export type LoanMovement = z.infer<typeof loanMovementSchema> & {
  entry_id: string;
  seq: number;
};
export type LoanRequest = z.infer<typeof loanRequestSchema>;
export function loanSummary(loan: Loan, movements: LoanMovement[]) {
  const rows = movements
    .filter((m) => m.loan_id === loan.id)
    .sort(
      (a, b) => a.occurred_on.localeCompare(b.occurred_on) || a.seq - b.seq,
    );
  let outstanding = 0,
    advanced = 0,
    repaid = 0;
  const history = rows.map((m) => {
    if (m.kind === "advance") {
      advanced += m.amount_cents;
      outstanding += m.amount_cents;
    } else {
      repaid += m.amount_cents;
      outstanding -= m.amount_cents;
    }
    return { ...m, outstanding };
  });
  const shares: Partial<Record<PersonId, number>> = {
    [loan.owner_a]: Math.ceil(outstanding / 2),
    [loan.owner_b]: Math.floor(outstanding / 2),
  };
  return { advanced, repaid, outstanding, shares, history };
}
