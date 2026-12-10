import React from "react";
import { createRoot } from "react-dom/client";
import { DutyApp } from "./DutyApp";
import "./style.css";

const container = document.getElementById("duty-root");
if (!container) throw new Error("duty-root container missing");

createRoot(container).render(
  <React.StrictMode>
    <DutyApp />
  </React.StrictMode>,
);
