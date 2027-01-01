// Started by the tests as a separate process, which is then killed. Takes the ids of changed workspaces as messages.
import { WorkspaceManager } from "../src/manager.ts";
import { type cloneUrls, createContext } from "./harness.ts";

const [name = "", clone = "normal"] = process.argv.slice(2);
const manager = new WorkspaceManager(createContext(name, clone as keyof typeof cloneUrls));
await manager.start();
process.on("message", (id) => void manager.changed(String(id)));
process.send?.("ready");
