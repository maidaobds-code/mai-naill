"use client";
// Browser preview / system print of a receipt. Uses the same rows as the
// Star mPOP picture (lib/receiptLayout.js), so preview and paper match.
import { receiptRows } from "../lib/receiptLayout";

export default function ReceiptPaper({ sale, store, documentType = "receipt", logoUrl = "", active = false }) {
  const rows = receiptRows(sale || {}, store || {}, documentType, { logo: Boolean(logoUrl) });
  return (
    <div className={`printDocument receiptSheetDocument ${active ? "active" : ""}`}>
      <div className="printPaper receiptSheet">
        {rows.map((row, index) => {
          const size = `size-${row.size || "m"}`;
          if (row.type === "logo") return <img key={index} className="receiptSheetLogo" src={logoUrl} alt={store?.salonName || "Logo"} />;
          if (row.type === "gap") return <div key={index} className="receiptSheetGap" />;
          if (row.type === "rule") return <div key={index} className={row.strong ? "receiptSheetRule strong" : "receiptSheetRule"} />;
          if (row.type === "text") return <div key={index} className={`receiptSheetText ${size} ${row.bold ? "bold" : ""} ${row.align === "left" ? "left" : ""}`}>{row.text}</div>;
          return <div key={index} className={`receiptSheetPair ${size} ${row.bold ? "bold" : ""} ${row.underline ? "underline" : ""}`}><span>{row.left}</span><span>{row.right}</span></div>;
        })}
      </div>
    </div>
  );
}
