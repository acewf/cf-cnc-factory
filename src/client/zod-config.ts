// Imported first by main.tsx, so it runs before any module that builds a zod
// schema: zod probes `new Function("")` to decide whether it may compile
// schemas, and a page under a CSP without 'unsafe-eval' reports that caught
// probe as a violation.
import { z } from "zod";

z.config({ jitless: true });
