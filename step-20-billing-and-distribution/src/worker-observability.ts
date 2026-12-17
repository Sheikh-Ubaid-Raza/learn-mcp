import { tracing } from "cloudflare:workers";
import { configureTracing, type TracingAdapter } from "./observability";

// Imported only by the Worker entry point. Node scripts and PGlite tests never
// load this module, so `cloudflare:workers` is resolved only in the runtime.
configureTracing(tracing as unknown as TracingAdapter);
