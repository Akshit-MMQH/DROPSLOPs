// Started by the crash test as a separate process, which is then killed in the middle of a build.
import { runDeployment } from "../src/pipeline.ts";
import { createContext } from "./harness.ts";

await runDeployment(createContext("crash"), process.argv[2]!);
