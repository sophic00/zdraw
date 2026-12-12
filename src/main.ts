import "./styles.css";
import { Store } from "./state";
import { mountApp } from "./ui/app-shell";

const root = document.getElementById("app");
if (!root) {
  throw new Error("Missing #app container");
}

const store = new Store();
mountApp(root, store);
void store.init();
