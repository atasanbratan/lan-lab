import { createRoot } from "react-dom/client";
import "../shared/styles.css";
import "./teacher.css";
import { App } from "./App";
import { ErrorBoundary } from "../shared/ui";

createRoot(document.getElementById("root")!).render(<ErrorBoundary><App /></ErrorBoundary>);
