import { z } from "zod";

export const ACCOUNT_TYPES = ["OPTIONS", "STOCKS", "SIM", "GENERAL"] as const;

export const createAccountSchema = z.object({
  name: z.string().trim().min(1, "Account name is required").max(80),
  broker: z.string().trim().min(1).max(50).default("thinkorswim"),
  accountType: z.enum(ACCOUNT_TYPES).default("GENERAL"),
  initialBalance: z.coerce.number().finite().min(0).default(10000),
});

export const updateAccountSchema = createAccountSchema;

export type CreateAccountInput = z.infer<typeof createAccountSchema>;
export type UpdateAccountInput = z.infer<typeof updateAccountSchema>;
