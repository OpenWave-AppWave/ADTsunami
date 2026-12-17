import { config } from "zod";

// The pages' CSP allows no eval (src/proxy.ts): zod would probe `new Function` on its first parse and raise a violation.
config({ jitless: true });
