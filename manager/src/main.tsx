import React from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import App from "./App";
import { AuthProvider } from "./context/AuthContext";
import { insideTelegram, telegramWebApp } from "./lib/telegram";
import "./index.css";

if (insideTelegram) {
  telegramWebApp?.ready();
  telegramWebApp?.expand();
  telegramWebApp?.setHeaderColor?.("#131026"); // navy
  telegramWebApp?.setBackgroundColor?.("#FAF9F6"); // canvas
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <BrowserRouter>
      <AuthProvider>
        <App />
      </AuthProvider>
    </BrowserRouter>
  </React.StrictMode>
);
