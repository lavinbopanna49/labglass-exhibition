import { useEffect, useMemo, useRef, useState } from "react";
import html2canvas from "html2canvas";
import { jsPDF } from "jspdf";
import { supabase } from "./supabase";
import agiGroupLogo from "./assets/agi-group-logo.jpg";
import hsmInsignia from "./assets/hsm-insignia.png";
import "./Quotation.css";
import "./QuotationLetter.css";

/* ------------------------------------------------------------------ */
/* HELPERS                                                             */
/* ------------------------------------------------------------------ */

// crypto.randomUUID only works on https or localhost, so keep a fallback.
const makeId = () =>
  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;

const createItem = () => ({
  id: makeId(),
  description: "",
  quantity: 1,
  unit: "nos",
  rate: 0,
});

// Indian financial year, e.g. "2026-27" (April to March)
function financialYear(date = new Date()) {
  const year = date.getFullYear();
  const start = date.getMonth() >= 3 ? year : year - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, "0")}`;
}

// "Deccan Fine Chemicals (India) Pvt Ltd" -> "DFC"
function companyCode(company) {
  const skip = ["pvt", "private", "ltd", "limited", "llp", "and", "&", "the", "co", "company"];
  const letters = (company || "")
    .replace(/\(.*?\)/g, " ")
    .replace(/[^a-zA-Z\s&]/g, " ")
    .split(/\s+/)
    .filter((word) => word && !skip.includes(word.toLowerCase()))
    .map((word) => word[0].toUpperCase())
    .join("")
    .slice(0, 4);

  return letters || "CUST";
}

function makeReference(company, fy, sequence) {
  return `HSM-India/${companyCode(company)}/${fy}/${String(sequence).padStart(4, "0")}`;
}

// 2026-11-25 -> 25.11.2026
function printDate(isoDate) {
  if (!isoDate) return "";
  const [y, m, d] = isoDate.split("-");
  return `${d}.${m}.${y}`;
}

// Today's date in the user's own time zone (toISOString() alone gives the UTC date).
const todayISO = () => {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
};

// Production / dispatch fields that are changed outside the quotation editor.
const WORKFLOW_FIELDS = [
  "unitAllocation",
  "dueDate",
  "extraSpecifications",
  "readyForDispatch",
  "productionStatus",
  "dispatchedAt",
  "dispatchDetails",
];

// 123196 -> 1,23,196.00
const amountText = (value) =>
  new Intl.NumberFormat("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Number(value) || 0);

const money = (value) =>
  new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 2,
  }).format(Number(value) || 0);

function visitorAddress(visitor) {
  return [
    visitor.city,
    [visitor.state || visitor.union_territory, visitor.country].filter(Boolean).join(", "),
  ]
    .filter(Boolean)
    .join("\n");
}

// Wait until every logo/image inside the quotation has loaded before html2canvas captures it.
async function waitForQuotationImages(root) {
  const images = Array.from(root.querySelectorAll("img"));

  await Promise.all(
    images.map((img) => {
      if (img.complete) {
        if (img.naturalWidth > 0) return Promise.resolve();
        return Promise.reject(
          new Error(
            `The ${img.alt || "quotation"} image could not be loaded. Check its file path.`,
          ),
        );
      }

      return new Promise((resolve, reject) => {
        const timeout = window.setTimeout(() => {
          cleanup();
          reject(new Error(`Timed out loading the ${img.alt || "quotation"} image.`));
        }, 15000);

        const cleanup = () => {
          window.clearTimeout(timeout);
          img.removeEventListener("load", handleLoad);
          img.removeEventListener("error", handleError);
        };

        const handleLoad = () => {
          cleanup();
          img.naturalWidth > 0
            ? resolve()
            : reject(
                new Error(`The ${img.alt || "quotation"} image loaded without valid image data.`),
              );
        };

        const handleError = () => {
          cleanup();
          reject(
            new Error(
              `The ${img.alt || "quotation"} image could not be loaded. Check its file path.`,
            ),
          );
        };

        img.addEventListener("load", handleLoad, { once: true });
        img.addEventListener("error", handleError, { once: true });
      });
    }),
  );
}

// Builds the PDF page by page from an off-screen copy of the quotation. Every A4
// page has the letterhead at the top and the registered-office footer at the bottom.
//
//   Standard: one page if everything fits. Otherwise page 1 is the letter only,
//             and the product table and everything below it move to page 2.
//   Bulk:     page 1 is the covering letter; the product table and everything
//             below it always start on page 2.
//
// A table too long for one page continues on the next; rows are never cut in half.
async function buildQuotationPdf(sheet, isBulk, itemCount) {
  const PAGE_W = 210;
  const PAGE_H = 297;

  const pageRoot = sheet.closest(".quotation-page");
  const stage = document.createElement("div");
  stage.className = pageRoot ? pageRoot.className : "";
  stage.style.cssText =
    "position:absolute;left:-12000px;top:0;display:block;width:210mm;min-height:0;margin:0;padding:0;background:#fff;overflow:visible;";
  const scroll = { x: window.scrollX, y: window.scrollY };
  document.body.appendChild(stage);
  window.scrollTo(0, 0);

  try {
    // Height of one A4 page in CSS pixels.
    const probe = document.createElement("div");
    probe.style.cssText = "width:1px;height:297mm;";
    stage.appendChild(probe);
    const pageHeightPx = probe.getBoundingClientRect().height;
    stage.removeChild(probe);

    // Same A4 size and margins for every page of both workflows. Set inline so the
    // stylesheets' different paddings cannot move the footer.
    const setStyles = (el, styles) =>
      Object.entries(styles).forEach(([name, value]) =>
        el.style.setProperty(name, value, "important"),
      );
    const plainBox = {
      "box-sizing": "border-box",
      width: "210mm",
      "min-width": "210mm",
      "max-width": "210mm",
      margin: "0",
      border: "0",
      "border-radius": "0",
      "box-shadow": "none",
    };
    const makeA4 = (el) =>
      setStyles(el, {
        ...plainBox,
        "min-height": "297mm",
        padding: "15mm 17mm 10mm",
        display: "flex",
        "flex-direction": "column",
      });

    const host = isBulk ? sheet.cloneNode(false) : stage;
    if (isBulk) {
      setStyles(host, { ...plainBox, padding: "0" });
      stage.appendChild(host);
    }
    const pages = [];

    let flat;
    let makeShell;
    if (isBulk) {
      const letterEl = sheet.querySelector(".quotation-letter-content");
      const detailsEl = sheet.querySelector(".quotation-details-content");
      if (!letterEl || !detailsEl) throw new Error("Could not find the bulk quotation pages.");

      // Page 1: the covering letter (already has its own letterhead and signatory).
      const letterPage = letterEl.cloneNode(true);
      makeA4(letterPage);
      host.appendChild(letterPage);
      pages.push(letterPage);

      flat = Array.from(detailsEl.children);
      makeShell = () => detailsEl.cloneNode(false);
    } else {
      flat = [];
      Array.from(sheet.children).forEach((child) => {
        if (
          child.classList.contains("quotation-letter-content") ||
          child.classList.contains("quotation-details-content")
        ) {
          flat.push(...Array.from(child.children));
        } else {
          flat.push(child);
        }
      });
      makeShell = () => sheet.cloneNode(false);
    }

    // Split the flow into: top blocks | products table | terms | signatory.
    const productsIdx = flat.findIndex((n) => n.classList.contains("ql-products-page"));
    let signoffIdx = -1;
    flat.forEach((n, i) => {
      if (n.classList.contains("ql-footer-signoff")) signoffIdx = i;
    });
    if (productsIdx < 0 || signoffIdx < 0) {
      throw new Error("Could not find the product table or signatory block to build the PDF.");
    }

    const preBlocks = flat.slice(0, productsIdx);
    const productsEl = flat[productsIdx];
    const afterBlocks = flat.slice(productsIdx + 1, signoffIdx);
    const signoffEl = flat[signoffIdx];
    const letterheadEl =
      preBlocks.find((n) => n.classList.contains("ql-letterhead")) || preBlocks[0];
    const contTop = letterheadEl ? [letterheadEl] : [];

    const tableEl = productsEl.querySelector("table");
    const theadEl = tableEl.tHead;
    const bodyRows = Array.from(tableEl.tBodies[0].rows);
    const itemRows = bodyRows.slice(0, itemCount);
    const summaryRows = bodyRows.slice(itemCount);

    const overflows = (page) => page.el.getBoundingClientRect().height > pageHeightPx + 2;

    // Every page = top blocks + table (optional) + footer. The signature is added
    // only to the page where the quotation ends.
    const addPage = async (topNodes, { withTable = true } = {}) => {
      const el = makeShell();
      makeA4(el);
      topNodes.forEach((n) => el.appendChild(n.cloneNode(true)));

      let section = null;
      let tbody = null;
      if (withTable) {
        section = productsEl.cloneNode(false);
        const table = tableEl.cloneNode(false);
        if (theadEl) table.appendChild(theadEl.cloneNode(true));
        tbody = tableEl.tBodies[0].cloneNode(false);
        table.appendChild(tbody);
        section.appendChild(table);
        el.appendChild(section);
      }

      const signoff = signoffEl.cloneNode(true);
      signoff.querySelector(".ql-signoff")?.remove();
      el.appendChild(signoff);
      host.appendChild(el);
      await waitForQuotationImages(el);

      const page = { el, section, tbody, signoff };
      pages.push(el);
      return page;
    };

    const sign = async (page) => {
      const signed = signoffEl.cloneNode(true);
      page.signoff.replaceWith(signed);
      page.signoff = signed;
      await waitForQuotationImages(page.el);
    };

    // If a page is slightly too long, tighten its spacing before adding another page.
    const fits = (page) => {
      if (!overflows(page)) return true;
      page.el.classList.add("ql-compact");
      if (!overflows(page)) return true;
      page.el.classList.remove("ql-compact");
      return false;
    };

    const discard = (page) => {
      host.removeChild(page.el);
      pages.splice(pages.indexOf(page.el), 1);
    };

    // Standard: use a single page only if the whole quotation fits on it.
    let fitsOnOnePage = false;
    if (!isBulk) {
      const single = await addPage(preBlocks);
      bodyRows.forEach((r) => single.tbody.appendChild(r.cloneNode(true)));
      await sign(single);
      afterBlocks.forEach((n) => single.el.insertBefore(n.cloneNode(true), single.signoff));
      fitsOnOnePage = fits(single);

      if (!fitsOnOnePage) {
        discard(single);
        // Page 1: letterhead, letter and registered-office footer only.
        await addPage(preBlocks, { withTable: false });
      }
    }

    if (!fitsOnOnePage) {
      // The product table and everything below it start on a fresh page.
      let current = await addPage(contTop);

      for (const row of itemRows) {
        const rowClone = row.cloneNode(true);
        current.tbody.appendChild(rowClone);
        if (!overflows(current)) continue;

        current.tbody.removeChild(rowClone);

        if (current.tbody.children.length === 0) {
          // A single row taller than a whole page: keep it (sliced below).
          current.tbody.appendChild(rowClone);
          continue;
        }

        current = await addPage(contTop);
        current.tbody.appendChild(rowClone);
      }

      // Totals rows stay with the table. If they do not fit, carry the last item row with them.
      let last = current;
      const rowsOnLast = last.tbody.children.length;
      summaryRows.forEach((r) => last.tbody.appendChild(r.cloneNode(true)));
      if (overflows(last) && rowsOnLast > 1) {
        for (let i = 0; i < summaryRows.length; i++) last.tbody.removeChild(last.tbody.lastChild);
        const carried = last.tbody.removeChild(last.tbody.lastChild);
        last = await addPage(contTop);
        last.tbody.appendChild(carried);
        summaryRows.forEach((r) => last.tbody.appendChild(r.cloneNode(true)));
      }

      // Terms and signature go under the table; if they do not fit they get their own page.
      await sign(last);
      const nodes = afterBlocks.map((n) => n.cloneNode(true));
      nodes.forEach((n) => last.el.insertBefore(n, last.signoff));
      if (!fits(last)) {
        nodes.forEach((n) => last.el.removeChild(n));
        last.signoff.querySelector(".ql-signoff")?.remove();
        const extra = await addPage(contTop, { withTable: false });
        await sign(extra);
        afterBlocks.forEach((n) => extra.el.insertBefore(n.cloneNode(true), extra.signoff));
        fits(extra);
      }
    }

    await waitForQuotationImages(stage);
    if (document.fonts?.ready) await document.fonts.ready;

    const pdf = new jsPDF({ unit: "mm", format: "a4", orientation: "portrait" });
    let firstPage = true;

    for (const el of pages) {
      const canvas = await html2canvas(el, {
        scale: 2,
        windowWidth: 1200,
        scrollX: 0,
        scrollY: 0,
        useCORS: true,
        allowTaint: false,
        imageTimeout: 20000,
        backgroundColor: "#ffffff",
      });

      const pxPerPage = Math.floor((canvas.width * PAGE_H) / PAGE_W);

      // Up to 25% too tall: shrink it onto one A4 page, so nothing spills onto an extra page.
      if (canvas.height <= pxPerPage * 1.25) {
        const scale = Math.min(1, pxPerPage / canvas.height);
        const width = PAGE_W * scale;
        if (!firstPage) pdf.addPage();
        firstPage = false;
        pdf.addImage(
          canvas.toDataURL("image/jpeg", 0.98),
          "JPEG",
          (PAGE_W - width) / 2,
          0,
          width,
          (canvas.height * width) / canvas.width,
        );
        continue;
      }

      // Much taller than A4 (one enormous block): slice it, and never add a blank slice.
      for (let top = 0; top < canvas.height; top += pxPerPage) {
        const sliceH = Math.min(pxPerPage, canvas.height - top);
        const slice = document.createElement("canvas");
        slice.width = canvas.width;
        slice.height = sliceH;
        const ctx = slice.getContext("2d");
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, slice.width, slice.height);
        ctx.drawImage(canvas, 0, top, canvas.width, sliceH, 0, 0, canvas.width, sliceH);

        const pixels = ctx.getImageData(0, 0, slice.width, slice.height).data;
        if (!pixels.some((value) => value < 245)) continue;

        if (!firstPage) pdf.addPage();
        firstPage = false;
        pdf.addImage(
          slice.toDataURL("image/jpeg", 0.98),
          "JPEG",
          0,
          0,
          PAGE_W,
          (sliceH * PAGE_W) / canvas.width,
        );
      }
    }

    return pdf.output("blob");
  } finally {
    stage.remove();
    window.scrollTo(scroll.x, scroll.y);
  }
}

/* ------------------------------------------------------------------ */
/* DEFAULT LETTER TEXT (taken from the sample quotation)               */
/* ------------------------------------------------------------------ */

const DEFAULTS = {
  salutation: "Dear Sir,",
  subject: "Quotation for the supply of Labglass Products",
  intro:
    "We have pleasure in enclosing herewith our rates wherein we have quoted our competitive rates for the best Quality items taking into consideration the use for which you require these units.\n\nWe hope you will find our quoted rates competitive and in line with your requirements and you will place your valuable order with us in due course.\n\nShould you require any further clarification, please do not hesitate to write to us. We shall send you all particulars immediately on receipt of your letter.",
  closing: "Awaiting your valued orders and assuring you of our best services always.",
  prices: "Exclusive of Sales Taxes",
  delivery: "Within 6 - 8 weeks after receipt of PO",
  payments: "100% Against Delivery",
  forTerms: "Your Stores",
  validity: "30 days",
};

const emptyCustomer = {
  company: "",
  address: "",
  attention: "",
  designation: "",
  email: "",
  phone: "",
};

/* ------------------------------------------------------------------ */
/* EDITABLE FIELDS: input on screen, plain text when printed           */
/* ------------------------------------------------------------------ */

function TextField({ value, onChange, placeholder, className = "", ...rest }) {
  return (
    <>
      <input
        className={`ql-input no-print ${className}`}
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        {...rest}
      />
      <span className={`print-only ${className}`}>{String(value ?? "").trim()}</span>
    </>
  );
}

function AreaField({ value, onChange, placeholder, rows = 3, charsPerLine = 70, className = "" }) {
  // Grow the box with the text so nothing is hidden.
  const neededRows = String(value || "")
    .split("\n")
    .reduce((total, line) => total + Math.max(1, Math.ceil(line.length / charsPerLine)), 0);

  return (
    <>
      <textarea
        className={`ql-input ql-area no-print ${className}`}
        value={value}
        rows={Math.max(rows, neededRows)}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
      />
      <div className={`print-only ql-pre ${className}`}>{value}</div>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* MAIN COMPONENT                                                      */
/* ------------------------------------------------------------------ */

// Registered as soon as this file is imported, so it runs before any Back-button
// listener the main app adds later.
let quotationBackHandler = null;
if (typeof window !== "undefined") {
  window.addEventListener("popstate", (event) => quotationBackHandler?.(event), true);
}

export default function Quotation({ onClose, initialMode = "home", userRole = "admin" }) {
  const params = new URLSearchParams(window.location.search);
  const visitorIdFromUrl = params.get("visitor_id");

  const [mode, setMode] = useState(initialMode || "home");
  const isEmployee = userRole === "employee";

  // Keep quotation screens in browser history so Back returns to the
  // previous quotation screen instead of leaving the quotation module.
  const navigationSeededRef = useRef(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const previousModeRef = useRef("home");

  // Screens that belong to Quotation Management. Back / Close from any of them
  // lead to the Quotation Management home, not to the main app home.
  const MANAGEMENT_MODES = ["all", "bulk", "orders", "allocation", "create", "bulk-create"];

  const historyIndex = () => window.history.state?.quotationIndex ?? 0;

  useEffect(() => {
    if (!navigationSeededRef.current) {
      const base = window.history.state || {};
      const currentUrl = window.location.pathname + window.location.search + window.location.hash;
      const startMode = initialMode || "home";
      const isDirectManagementEntry =
        !isEmployee && ["all", "bulk", "orders", "allocation"].includes(startMode);

      if (isDirectManagementEntry) {
        // A direct entry such as Orders gets a real Quotation Management
        // parent route, followed by the requested management screen.
        window.history.replaceState(
          { ...base, quotationScreen: true, quotationMode: "home", quotationIndex: 0 },
          "",
          "/quotations",
        );
        window.history.pushState(
          { ...base, quotationScreen: true, quotationMode: startMode, quotationIndex: 1 },
          "",
          currentUrl,
        );
      } else {
        // The app route itself represents the initial quotation/queue screen.
        // Replace it rather than creating a duplicate entry at the same URL.
        window.history.replaceState(
          { ...base, quotationScreen: true, quotationMode: startMode, quotationIndex: 0 },
          "",
          currentUrl,
        );
      }

      navigationSeededRef.current = true;
    }

    const handlePopState = (event) => {
      const current = modeRef.current;
      const quotationEntry = Boolean(event.state?.quotationScreen);

      // Keep the main app's own Back handling out while we are in this module.
      event.stopImmediatePropagation();

      // Any management screen: Back goes to Quotation Management.
      if (MANAGEMENT_MODES.includes(current)) {
        const state = {
          ...(event.state || {}),
          quotationScreen: true,
          quotationMode: "home",
          quotationIndex: event.state?.quotationIndex ?? 0,
        };
        window.history[quotationEntry ? "replaceState" : "pushState"](
          state,
          "",
          window.location.href,
        );
        modeRef.current = "home";
        setMode("home");
        return;
      }

      // Already on Quotation Management: skip older quotation entries and leave.
      if (current === "home" && quotationEntry) {
        window.history.back();
        return;
      }

      // Production / dispatch / trading queues.
      if (quotationEntry) {
        setMode(event.state.quotationMode || "home");
        return;
      }

      onCloseRef.current?.({ fromHistory: true });
    };

    quotationBackHandler = handlePopState;
    return () => {
      if (quotationBackHandler === handlePopState) quotationBackHandler = null;
    };
  }, []);

  function navigateQuotationMode(nextMode, { replace = false } = {}) {
    const index = historyIndex();
    const state = {
      ...(window.history.state || {}),
      quotationScreen: true,
      quotationMode: nextMode,
      quotationIndex: replace ? index : index + 1,
    };
    if (replace) {
      window.history.replaceState(state, "", window.location.href);
    } else {
      previousModeRef.current = modeRef.current;
      window.history.pushState(state, "", window.location.href);
    }
    setMode(nextMode);
  }

  // On-screen Back button. It switches screens directly (it does not rely on
  // browser history), always to the screen one level up inside Quotation
  // Management:
  //   Create / Edit      -> the list it was opened from (or Quotation Home)
  //   Create Bulk        -> Bulk Quotations
  //   All / Bulk / Orders / Unit Allocation -> Quotation Home
  // Only the production / dispatch / trading queues (opened from the main
  // home) and the employee workspace leave the module.
  function goBack() {
    if (isEmployee || !MANAGEMENT_MODES.includes(mode)) {
      onCloseRef.current?.();
      return;
    }

    let target = "home";
    if (mode === "create") {
      const from = previousModeRef.current;
      target = ["all", "bulk", "orders"].includes(from) ? from : "home";
    } else if (mode === "bulk-create") {
      target = "bulk";
    }
    navigateQuotationMode(target, { replace: true });
  }

  // CRM visitors for the customer dropdown
  const [visitors, setVisitors] = useState([]);
  const [loadingVisitors, setLoadingVisitors] = useState(false);
  const [visitorsError, setVisitorsError] = useState("");
  const [selectedVisitorId, setSelectedVisitorId] = useState("");

  // Saved quotations
  const [quotations, setQuotations] = useState([]);
  const [loadingQuotations, setLoadingQuotations] = useState(false);
  const [quotationError, setQuotationError] = useState("");
  const [quotationSort, setQuotationSort] = useState("date-desc");
  const [editingQuotationId, setEditingQuotationId] = useState(null);
  const [deletingQuotationId, setDeletingQuotationId] = useState(null);

  // Unit allocation is managed inside the quotation module and stored with each
  // quotation item's existing quotation_data JSON.
  const [allocationQuotations, setAllocationQuotations] = useState([]);
  const [allocationLoading, setAllocationLoading] = useState(false);
  const [allocationSavingId, setAllocationSavingId] = useState("");
  const [allocationSearch, setAllocationSearch] = useState("");
  const [allocationFilter, setAllocationFilter] = useState("all");
  const [expandedDispatchKey, setExpandedDispatchKey] = useState("");
  const [dispatchView, setDispatchView] = useState("ready");
  const [dispatchDrafts, setDispatchDrafts] = useState({});

  const [saving, setSaving] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [printAfterLoad, setPrintAfterLoad] = useState(false);
  const [saveMessage, setSaveMessage] = useState("");
  const quotationSheetRef = useRef(null);

  // Reference number parts
  const [fy, setFy] = useState(financialYear());
  const [sequence, setSequence] = useState(1);
  const [reference, setReference] = useState("");
  const [referenceEdited, setReferenceEdited] = useState(false);

  // Letter
  const [quotationDate, setQuotationDate] = useState(todayISO());
  const [customer, setCustomer] = useState(emptyCustomer);
  const [salutation, setSalutation] = useState(DEFAULTS.salutation);
  const [subject, setSubject] = useState(DEFAULTS.subject);
  const [intro, setIntro] = useState(DEFAULTS.intro);
  const [closing, setClosing] = useState(DEFAULTS.closing);

  // Products & pricing
  const [items, setItems] = useState([createItem()]);
  const [discount, setDiscount] = useState(0);
  const [gstRate, setGstRate] = useState(18);
  const [showGstInTotals, setShowGstInTotals] = useState(false);
  const [showSpecialDiscountInTable, setShowSpecialDiscountInTable] = useState(true);
  const [freight, setFreight] = useState(0);
  const [showFreightInTable, setShowFreightInTable] = useState(false);
  // Terms & conditions
  const [prices, setPrices] = useState(DEFAULTS.prices);
  const [delivery, setDelivery] = useState(DEFAULTS.delivery);
  const [payments, setPayments] = useState(DEFAULTS.payments);
  const [forTerms, setForTerms] = useState(DEFAULTS.forTerms);
  const [validity, setValidity] = useState(DEFAULTS.validity);
  const [warranty, setWarranty] = useState("");
  const [freightInsurance, setFreightInsurance] = useState("");

  const taxes = `GST @ ${Number(gstRate) || 0}% ${
    showGstInTotals ? "(included in Grand Total)" : "Extra"
  }`;
  const quotationDraftKey = "hs-martin-quotation-draft-v1";
  const [draftSavedAt, setDraftSavedAt] = useState("");

  // Autosave the working quotation locally as the user types. This protects
  // the draft when switching apps with Alt+Tab, refreshing, or returning later.
  useEffect(() => {
    if (mode !== "create" && mode !== "bulk-create") return;
    const draft = {
      mode,
      fy,
      sequence,
      reference,
      referenceEdited,
      quotationDate,
      customer,
      selectedVisitorId,
      salutation,
      subject,
      intro,
      closing,
      items,
      discount,
      gstRate,
      showGstInTotals,
      showSpecialDiscountInTable,
      prices,
      delivery,
      payments,
      forTerms,
      validity,
      freight,
      showFreightInTable,
      warranty,
      freightInsurance,
      editingQuotationId,
      savedAt: new Date().toISOString(),
    };
    const timer = window.setTimeout(() => {
      try {
        window.localStorage.setItem(quotationDraftKey, JSON.stringify(draft));
        setDraftSavedAt(draft.savedAt);
      } catch (error) {
        console.warn("Could not autosave quotation draft locally:", error);
      }
    }, 400);
    return () => window.clearTimeout(timer);
  }, [
    mode,
    fy,
    sequence,
    reference,
    referenceEdited,
    quotationDate,
    customer,
    selectedVisitorId,
    salutation,
    subject,
    intro,
    closing,
    items,
    discount,
    gstRate,
    showGstInTotals,
    showSpecialDiscountInTable,
    prices,
    delivery,
    payments,
    forTerms,
    validity,
    freight,
    showFreightInTable,
    warranty,
    freightInsurance,
    editingQuotationId,
  ]);

  function restoreQuotationDraft(draft) {
    if (!draft) return false;
    setFy(draft.fy || financialYear());
    setSequence(draft.sequence || 1);
    setReference(draft.reference || "");
    setReferenceEdited(Boolean(draft.referenceEdited));
    setQuotationDate(draft.quotationDate || todayISO());
    setCustomer(draft.customer || emptyCustomer);
    setSelectedVisitorId(draft.selectedVisitorId || "");
    setSalutation(draft.salutation || DEFAULTS.salutation);
    setSubject(draft.subject || DEFAULTS.subject);
    setIntro(draft.intro || DEFAULTS.intro);
    setClosing(draft.closing || DEFAULTS.closing);
    setItems(Array.isArray(draft.items) && draft.items.length ? draft.items : [createItem()]);
    setDiscount(draft.discount ?? 0);
    setGstRate(draft.gstRate ?? 18);
    setShowGstInTotals(Boolean(draft.showGstInTotals));
    setShowSpecialDiscountInTable(draft.showSpecialDiscountInTable ?? true);
    setPrices(draft.prices || DEFAULTS.prices);
    setDelivery(draft.delivery || DEFAULTS.delivery);
    setPayments(draft.payments || DEFAULTS.payments);
    setForTerms(draft.forTerms || DEFAULTS.forTerms);
    setValidity(draft.validity || DEFAULTS.validity);
    setFreight(draft.freight ?? 0);
    setShowFreightInTable(draft.showFreightInTable ?? Number(draft.freight) > 0);
    setWarranty(draft.warranty || "");
    setFreightInsurance(draft.freightInsurance || "");
    setEditingQuotationId(draft.editingQuotationId || null);
    setMode(draft.mode === "bulk-create" ? "bulk-create" : "create");
    setDraftSavedAt(draft.savedAt || "");
    return true;
  }

  function getSavedQuotationDraft() {
    try {
      const raw = window.localStorage.getItem(quotationDraftKey);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  // Keep the reference in step with the company name unless typed by hand.
  useEffect(() => {
    if (!referenceEdited) {
      setReference(makeReference(customer.company, fy, sequence));
    }
  }, [customer.company, fy, sequence, referenceEdited]);

  // Print a saved quotation after its data has been loaded into the letter page.
  useEffect(() => {
    if (!printAfterLoad || (mode !== "create" && mode !== "bulk-create")) return;

    const timer = window.setTimeout(() => {
      window.print();
      setPrintAfterLoad(false);
    }, 500);

    return () => window.clearTimeout(timer);
  }, [printAfterLoad, mode]);

  /* ---------------- CRM visitors ---------------- */

  async function loadVisitors() {
    setLoadingVisitors(true);
    setVisitorsError("");

    const { data, error } = await supabase
      .from("visitors")
      .select("*")
      .order("name", { ascending: true });

    if (error) {
      setVisitorsError(error.message);
      setVisitors([]);
    } else {
      setVisitors(data || []);
    }

    setLoadingVisitors(false);
    return data || [];
  }

  function fillCustomerFromVisitor(visitor) {
    setSelectedVisitorId(visitor.id);
    setCustomer({
      company: visitor.company || "",
      address: visitorAddress(visitor),
      attention: visitor.name || "",
      designation: visitor.designation || "",
      email: visitor.email || "",
      phone: visitor.phone || "",
    });
  }

  function chooseVisitor(id) {
    if (!id) {
      setSelectedVisitorId("");
      setCustomer(emptyCustomer);
      return;
    }

    const visitor = visitors.find((item) => String(item.id) === String(id));
    if (visitor) fillCustomerFromVisitor(visitor);
  }

  function updateCustomer(field, value) {
    setCustomer((current) => ({ ...current, [field]: value }));
  }

  // Load list screens when they are opened directly from the homepage.
  useEffect(() => {
    if (["all", "bulk", "orders"].includes(initialMode)) loadQuotations();
    if (initialMode === "allocation") loadAllocationQuotations();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialMode]);

  // Opened from a visitor's Follow-ups entry (?visitor_id=...)
  useEffect(() => {
    if (isEmployee || !visitorIdFromUrl) return;

    async function openForVisitor() {
      const list = await loadVisitors();
      await startNewQuotation();

      const visitor = list.find((item) => String(item.id) === String(visitorIdFromUrl));
      if (visitor) fillCustomerFromVisitor(visitor);
    }

    openForVisitor();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visitorIdFromUrl, isEmployee]);

  /* ---------------- New quotation ---------------- */

  async function nextSequence() {
    const { data, error } = await supabase
      .from("quotations")
      .select("quotation_number")
      .order("created_at", { ascending: false })
      .limit(1000);

    if (error) {
      setSaveMessage(
        `Could not read the last quotation number: ${error.message}. Check the Ref. No. before saving.`,
      );
      return 1;
    }

    return (
      (data || []).reduce((highest, row) => {
        const match = /\/(\d+)\s*$/.exec(row.quotation_number || "");
        return match ? Math.max(highest, Number(match[1])) : highest;
      }, 0) + 1
    );
  }

  async function startNewQuotation(nextMode = "create") {
    setFy(financialYear());
    setReferenceEdited(false);
    setQuotationDate(todayISO());
    setCustomer(emptyCustomer);
    setSelectedVisitorId("");
    setSalutation(DEFAULTS.salutation);
    setSubject(DEFAULTS.subject);
    setIntro(DEFAULTS.intro);
    setClosing(DEFAULTS.closing);
    setItems([createItem()]);
    setDiscount(0);
    setGstRate(18);
    setShowGstInTotals(false);
    setShowSpecialDiscountInTable(true);
    setPrices(DEFAULTS.prices);
    setDelivery(DEFAULTS.delivery);
    setPayments(DEFAULTS.payments);
    setForTerms(DEFAULTS.forTerms);
    setValidity(DEFAULTS.validity);
    setFreight(0);
    setShowFreightInTable(false);
    setWarranty("");
    setFreightInsurance("");
    setSaveMessage("");
    setEditingQuotationId(null);
    navigateQuotationMode(nextMode);

    setSequence(await nextSequence());
  }

  async function openCreateQuotation() {
    const draft = getSavedQuotationDraft();
    if (
      draft &&
      window.confirm("A saved quotation draft was found. Would you like to resume it?")
    ) {
      restoreQuotationDraft(draft);
      navigateQuotationMode(draft.mode === "bulk-create" ? "bulk-create" : "create");
    } else {
      await startNewQuotation("create");
    }
    if (!visitors.length) await loadVisitors();
  }

  async function openCreateBulkQuotation() {
    const draft = getSavedQuotationDraft();
    if (
      draft &&
      window.confirm("A saved quotation draft was found. Would you like to resume it?")
    ) {
      restoreQuotationDraft(draft);
      navigateQuotationMode(draft.mode === "bulk-create" ? "bulk-create" : "create");
    } else {
      await startNewQuotation("bulk-create");
    }
    if (!visitors.length) await loadVisitors();
  }

  /* ---------------- Saved quotations ---------------- */

  async function loadQuotations() {
    setLoadingQuotations(true);
    setQuotationError("");

    const { data, error } = await supabase
      .from("quotations")
      .select(
        "id, quotation_number, iso_number, company, customer_name, quotation_date, created_at, pdf_path, is_sent, is_ordered, quotation_data",
      )
      .order("created_at", { ascending: false });

    if (error) {
      setQuotationError(error.message);
      setQuotations([]);
    } else {
      setQuotations(data || []);
    }

    setLoadingQuotations(false);
  }

  async function openAllQuotations() {
    navigateQuotationMode("all");
    await loadQuotations();
  }

  async function openBulkQuotations() {
    navigateQuotationMode("bulk");
    await loadQuotations();
  }

  async function openOrders() {
    navigateQuotationMode("orders");
    await loadQuotations();
  }

  async function openUnitAllocation() {
    navigateQuotationMode("allocation");
    await loadAllocationQuotations();
  }

  async function loadAllocationQuotations() {
    setAllocationLoading(true);
    const { data, error } = await supabase
      .from("quotations")
      .select(
        "id, quotation_number, iso_number, company, customer_name, quotation_date, created_at, quotation_data",
      )
      .order("created_at", { ascending: false });

    if (error) {
      setQuotationError(error.message);
      setAllocationQuotations([]);
    } else {
      setQuotationError("");
      setAllocationQuotations(data || []);
    }
    setAllocationLoading(false);
  }

  function openProductionQueue() {
    navigateQuotationMode("production");
  }

  // Run item saves one after another so a quick second edit cannot overwrite the first.
  const saveQueueRef = useRef(Promise.resolve());

  function saveAllocationItemField(...args) {
    const next = saveQueueRef.current.then(() => writeAllocationItemField(...args));
    saveQueueRef.current = next.catch(() => {});
    return next;
  }

  async function writeAllocationItemField(quotation, itemId, itemIndex, field, value) {
    if (!WORKFLOW_FIELDS.includes(field)) return;

    // Employees update only their permitted manufacturing workflow fields in
    // employee_jobs. They never read or write quotation records.
    if (isEmployee) {
      const employeeFieldMap = {
        dueDate: "due_date",
        extraSpecifications: "extra_specifications",
        readyForDispatch: "ready_for_dispatch",
        productionStatus: "production_status",
        dispatchedAt: "dispatched_at",
        dispatchDetails: "dispatch_details",
      };
      const column = employeeFieldMap[field];
      if (!column) return;
      const savingKey = String(quotation.id);
      setAllocationSavingId(savingKey);
      const { error } = await supabase
        .from("employee_jobs")
        .update({ [column]: value === undefined ? null : value })
        .eq("id", quotation.id);
      setAllocationSavingId("");
      if (error) {
        alert("Could not save manufacturing update: " + error.message);
        return false;
      }
      setAllocationQuotations((current) =>
        current.map((q) =>
          q.id === quotation.id
            ? {
                ...q,
                quotation_data: {
                  ...q.quotation_data,
                  items: (q.quotation_data?.items || []).map((item) => ({
                    ...item,
                    ...(item.id === quotation.id ? { [field]: value } : {}),
                  })),
                },
              }
            : q,
        ),
      );
      return true;
    }

    const savingKey = `${quotation.id}:${itemId || `legacy-${itemIndex}`}`;
    setAllocationSavingId(savingKey);

    const fail = (message) => {
      setAllocationSavingId("");
      alert("Could not save item details: " + message);
      return false;
    };

    // Always start from the database copy, not from what this screen loaded earlier.
    const { data: latest, error: readError } = await supabase
      .from("quotations")
      .select("quotation_data")
      .eq("id", quotation.id)
      .single();
    if (readError || !latest) return fail(readError?.message || "Quotation not found.");

    const currentData = latest.quotation_data || {};
    const currentItems = Array.isArray(currentData.items) ? currentData.items : [];
    const updatedItems = currentItems.map((item, index) =>
      (itemId ? item.id === itemId : index === itemIndex)
        ? { ...item, [field]: value === undefined ? null : value }
        : item,
    );
    const updatedQuotationData = { ...currentData, items: updatedItems };

    const { data: saved, error } = await supabase
      .from("quotations")
      .update({ quotation_data: updatedQuotationData })
      .eq("id", quotation.id)
      .select("id");

    if (error || !saved?.length) {
      return fail(
        error?.message || "The database did not accept the change (check update permission).",
      );
    }

    setAllocationQuotations((current) =>
      current.map((q) =>
        q.id === quotation.id ? { ...q, quotation_data: updatedQuotationData } : q,
      ),
    );
    setAllocationSavingId("");
    return true;
  }

  // Production Queue stays current without requiring a manual refresh.
  // It loads on entry, listens for Supabase quotation changes, and refreshes
  // when the browser tab becomes active again.
  useEffect(() => {
    if (mode !== "production" && mode !== "trading" && mode !== "dispatch") return undefined;

    let active = true;

    const refreshProductionData = async (showLoading = false) => {
      if (showLoading) setAllocationLoading(true);

      let data, error;
      if (isEmployee) {
        const result = await supabase
          .from("employee_jobs")
          .select(
            "id,iso_number,product,quantity,unit,unit_allocation,due_date,extra_specifications,production_status,ready_for_dispatch,dispatched_at,dispatch_details,created_at,updated_at",
          )
          .order("created_at", { ascending: false });
        error = result.error;
        data = (result.data || []).map((row) => ({
          id: row.id,
          iso_number: row.iso_number,
          created_at: row.created_at,
          quotation_data: {
            items: [
              {
                id: row.id,
                description: row.product,
                quantity: row.quantity,
                unit: row.unit,
                unitAllocation: row.unit_allocation,
                dueDate: row.due_date,
                extraSpecifications: row.extra_specifications,
                productionStatus: row.production_status,
                readyForDispatch: row.ready_for_dispatch,
                dispatchedAt: row.dispatched_at,
                dispatchDetails: row.dispatch_details || {},
              },
            ],
          },
        }));
      } else {
        const result = await supabase
          .from("quotations")
          .select(
            "id, quotation_number, iso_number, company, customer_name, quotation_date, created_at, quotation_data",
          )
          .order("created_at", { ascending: false });
        data = result.data;
        error = result.error;
      }

      if (!active) return;

      if (error) {
        setQuotationError(error.message);
      } else {
        setQuotationError("");
        setAllocationQuotations(data || []);
      }

      if (showLoading) setAllocationLoading(false);
    };

    refreshProductionData(true);

    const channel = supabase
      .channel(`${mode}-queue-quotation-updates`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: isEmployee ? "employee_jobs" : "quotations" },
        () => refreshProductionData(false),
      )
      .subscribe();

    const handleFocus = () => refreshProductionData(false);
    const handleVisibility = () => {
      if (document.visibilityState === "visible") {
        refreshProductionData(false);
      }
    };

    window.addEventListener("focus", handleFocus);
    document.addEventListener("visibilitychange", handleVisibility);

    // Fallback polling also keeps the queue updated if Supabase Realtime
    // has not been enabled for the quotations table.
    const pollId = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        refreshProductionData(false);
      }
    }, 30000);

    return () => {
      active = false;
      window.clearInterval(pollId);
      window.removeEventListener("focus", handleFocus);
      document.removeEventListener("visibilitychange", handleVisibility);
      supabase.removeChannel(channel);
    };
  }, [mode, isEmployee]);

  async function saveItemAllocation(quotation, itemId, itemIndex, allocation) {
    const hasAssignment = Boolean(String(allocation || "").trim());
    let isoNumber = quotation.iso_number || null;

    // Generate one ISO reference per quotation/order, only on its first assignment.
    // The database RPC handles concurrency so two employees cannot receive the same number.
    if (hasAssignment && !isoNumber) {
      const { data, error } = await supabase.rpc("assign_iso_number", {
        p_quotation_id: String(quotation.id),
      });

      if (error || !data) {
        alert(
          "Could not generate the ISO number. The item has not been assigned. " +
            (error?.message || "Please try again."),
        );
        return;
      }

      isoNumber = data;
      setAllocationQuotations((current) =>
        current.map((q) => (q.id === quotation.id ? { ...q, iso_number: isoNumber } : q)),
      );
    }

    return saveAllocationItemField(
      { ...quotation, iso_number: isoNumber },
      itemId,
      itemIndex,
      "unitAllocation",
      allocation,
    );
  }

  async function setQuotationOrdered(quotationId, isOrdered) {
    const { error } = await supabase
      .from("quotations")
      .update({ is_ordered: isOrdered })
      .eq("id", quotationId);
    if (error) {
      setQuotationError(error.message);
      return;
    }
    setQuotations((current) =>
      current.map((q) => (q.id === quotationId ? { ...q, is_ordered: isOrdered } : q)),
    );
  }

  async function editQuotation(q, shouldPrint = false, destinationMode = "create") {
    if (!q.quotation_data) {
      setQuotationError(
        "This quotation was created before editable quotation data was enabled. It cannot be edited; create a new quotation instead.",
      );
      return;
    }
    const data = q.quotation_data;
    setEditingQuotationId(shouldPrint ? null : q.id);
    setPrintAfterLoad(shouldPrint);
    setFy(data.fy || financialYear());
    setSequence(data.sequence || 1);
    setReference(q.quotation_number || "");
    setReferenceEdited(true);
    setQuotationDate(q.quotation_date || data.quotationDate || todayISO());
    setCustomer(data.customer || emptyCustomer);
    setSelectedVisitorId(data.selectedVisitorId || "");
    setSalutation(data.salutation ?? DEFAULTS.salutation);
    setSubject(data.subject ?? DEFAULTS.subject);
    setIntro(data.intro ?? DEFAULTS.intro);
    setClosing(data.closing ?? DEFAULTS.closing);
    setItems(Array.isArray(data.items) && data.items.length ? data.items : [createItem()]);
    setDiscount(data.discount ?? 0);
    setGstRate(data.gstRate ?? 18);
    setShowGstInTotals(Boolean(data.showGstInTotals));
    setShowSpecialDiscountInTable(data.showSpecialDiscountInTable !== false);
    setPrices(data.prices ?? DEFAULTS.prices);
    setDelivery(data.delivery ?? DEFAULTS.delivery);
    setPayments(data.payments ?? DEFAULTS.payments);
    setForTerms(data.forTerms ?? DEFAULTS.forTerms);
    setValidity(data.validity ?? DEFAULTS.validity);
    setFreight(data.freight ?? 0);
    setShowFreightInTable(data.showFreightInTable ?? Number(data.freight) > 0);
    setWarranty(data.warranty || "");
    setFreightInsurance(data.freightInsurance || "");
    setSaveMessage(
      shouldPrint
        ? `Ready to print ${q.quotation_number}.`
        : `Editing ${q.quotation_number}. Save to replace its PDF with the revised quotation.`,
    );
    navigateQuotationMode(
      shouldPrint ? (isBulkQuotation(q) ? "bulk-create" : "create") : destinationMode,
    );
  }

  /* ---------------- Product rows ---------------- */

  function updateItem(id, field, value) {
    setItems((current) =>
      current.map((item) => (item.id === id ? { ...item, [field]: value } : item)),
    );
  }

  function addItem() {
    setItems((current) => [...current, createItem()]);
  }

  function removeItem(id) {
    setItems((current) =>
      current.length === 1 ? current : current.filter((item) => item.id !== id),
    );
  }

  const lineAmount = (item) =>
    Math.max(0, Number(item.quantity) || 0) * Math.max(0, Number(item.rate) || 0);

  /* ---------------- Totals ---------------- */

  const subtotal = useMemo(
    () => items.reduce((total, item) => total + lineAmount(item), 0),
    [items],
  );

  const discountPercent = Math.min(100, Math.max(0, Number(discount) || 0));
  const discountAmount = subtotal * (discountPercent / 100);
  const netAmount = subtotal - discountAmount;
  // Freight is charged only when its row is ticked, so the printed totals always add up.
  const freightAmount = showFreightInTable ? Math.max(0, Number(freight) || 0) : 0;
  const taxableAmount = netAmount + freightAmount;
  const gstAmount = taxableAmount * (Math.max(0, Number(gstRate) || 0) / 100);
  const grandTotal = taxableAmount + gstAmount;

  /* ---------------- Open PDF print preview without saving ---------------- */

  async function previewQuotation() {
    if (!customer.company.trim()) {
      setSaveMessage("Please enter the customer company name.");
      return;
    }
    if (!items.some((item) => item.description.trim())) {
      setSaveMessage("Please enter at least one product description before previewing.");
      return;
    }
    if (!quotationSheetRef.current) {
      setSaveMessage("Could not find the quotation page to generate the PDF.");
      return;
    }

    // Open the tab immediately so the browser does not block it after the PDF
    // generation promise completes.
    const previewWindow = window.open("", "_blank");
    if (!previewWindow) {
      setSaveMessage("Please allow pop-ups to open the print preview.");
      return;
    }

    setPreviewing(true);
    setSaveMessage("Preparing print preview...");
    const sheet = quotationSheetRef.current;

    try {
      sheet.classList.add("pdf-exporting");
      await waitForQuotationImages(sheet);
      if (document.fonts?.ready) await document.fonts.ready;

      const pdfBlob = await buildQuotationPdf(sheet, mode === "bulk-create", items.length);

      const previewUrl = URL.createObjectURL(pdfBlob);
      previewWindow.location.href = previewUrl;
      setSaveMessage("Print preview opened in a new tab. Review it and print from there.");
    } catch (error) {
      previewWindow.close();
      setSaveMessage(error.message || "Could not generate the print preview.");
    } finally {
      sheet.classList.remove("pdf-exporting");
      setPreviewing(false);
    }
  }

  /* ---------------- Save an edited quotation as a new one ---------------- */

  const [saveAsNewPending, setSaveAsNewPending] = useState(false);

  async function saveAsNewQuotation() {
    if (!customer.company.trim() || !items.some((item) => item.description.trim())) {
      setSaveMessage(
        "Please enter the customer company name and at least one product description.",
      );
      return;
    }

    setSaving(true);
    const newFy = financialYear();
    const newSequence = await nextSequence();

    // The original stays as it is. The copy starts with no production or dispatch progress.
    setItems(
      items.map((item) => {
        const copy = { ...item, id: makeId() };
        WORKFLOW_FIELDS.forEach((field) => delete copy[field]);
        return copy;
      }),
    );
    setEditingQuotationId(null);
    setFy(newFy);
    setSequence(newSequence);
    setReferenceEdited(false);
    setReference(makeReference(customer.company, newFy, newSequence));
    setQuotationDate(todayISO());
    setSaveAsNewPending(true);
  }

  // Save once the new number and date are on the letter, so the PDF shows them.
  useEffect(() => {
    if (!saveAsNewPending) return;
    setSaveAsNewPending(false);
    saveQuotation();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saveAsNewPending]);

  /* ---------------- Create immutable PDF quotation ---------------- */

  async function saveQuotation() {
    if (!customer.company.trim()) {
      setSaveMessage("Please enter the customer company name.");
      return;
    }
    if (!items.some((item) => item.description.trim())) {
      setSaveMessage("Please enter at least one product description before saving.");
      return;
    }
    if (!quotationSheetRef.current) {
      setSaveMessage("Could not find the quotation page to generate the PDF.");
      return;
    }

    if (!editingQuotationId) {
      const { data: clash, error: clashError } = await supabase
        .from("quotations")
        .select("id")
        .eq("quotation_number", reference)
        .limit(1);
      if (clashError) {
        setSaving(false);
        setSaveMessage(clashError.message);
        return;
      }
      if (clash?.length) {
        setSaving(false);
        if (referenceEdited) {
          setSaveMessage(`${reference} is already used. Change the Ref. No. and save again.`);
        } else {
          setSequence(await nextSequence());
          setSaveMessage(
            `${reference} was already used, so the number has been updated. Check it and save again.`,
          );
        }
        return;
      }
    }

    setSaving(true);
    setSaveMessage("Generating quotation PDF...");
    let uploadedPath = null;

    try {
      // Convert the complete letter into a PDF before saving its database record.
      const sheet = quotationSheetRef.current;
      sheet.classList.add("pdf-exporting");

      // Make sure both the H.S. Martin logo and AGI Group JPG are decoded
      // before html2canvas takes its snapshot for the PDF.
      await waitForQuotationImages(sheet);
      if (document.fonts?.ready) await document.fonts.ready;

      const pdfBlob = await buildQuotationPdf(sheet, mode === "bulk-create", items.length);
      sheet.classList.remove("pdf-exporting");

      const safeReference = reference.replace(/[^a-zA-Z0-9-_]/g, "_");
      uploadedPath = `${new Date().getFullYear()}/${safeReference}_${Date.now()}.pdf`;

      setSaveMessage("Uploading PDF to Supabase...");
      const { error: uploadError } = await supabase.storage
        .from("quotation-pdfs")
        .upload(uploadedPath, pdfBlob, {
          contentType: "application/pdf",
          upsert: false,
        });
      if (uploadError) throw uploadError;

      const quotationData = {
        isBulk: mode === "bulk-create",
        fy,
        sequence,
        quotationDate,
        customer,
        selectedVisitorId,
        salutation,
        subject,
        intro,
        closing,
        items,
        discount,
        gstRate,
        showGstInTotals,
        showSpecialDiscountInTable,
        freight,
        showFreightInTable,
        prices,
        delivery,
        payments,
        forTerms,
        validity,
        warranty,
        freightInsurance,
      };
      const record = {
        quotation_number: reference,
        company: customer.company.trim(),
        customer_name: customer.attention.trim(),
        quotation_date: quotationDate,
        pdf_path: uploadedPath,
        quotation_data: quotationData,
      };

      setSaveMessage(
        editingQuotationId ? "Updating revised quotation..." : "Saving quotation record...",
      );
      let databaseError;
      let oldPdfPath = null;
      if (editingQuotationId) {
        const { data: existing, error: readError } = await supabase
          .from("quotations")
          .select("pdf_path, quotation_data")
          .eq("id", editingQuotationId)
          .single();
        if (readError) throw readError;
        oldPdfPath = existing?.pdf_path || null;

        // Keep allocation / production / dispatch progress made since the editor was opened.
        const savedItems = existing?.quotation_data?.items || [];
        quotationData.items = items.map((item) => {
          const saved = savedItems.find((old) => old.id === item.id);
          if (!saved) return item;
          const merged = { ...item };
          WORKFLOW_FIELDS.forEach((field) => {
            if (field in saved) merged[field] = saved[field];
          });
          return merged;
        });

        const { data: updated, error } = await supabase
          .from("quotations")
          .update(record)
          .eq("id", editingQuotationId)
          .select("id");
        databaseError =
          error ||
          (updated?.length
            ? null
            : new Error(
                "The quotation was not updated (it may have been deleted, or you lack update permission).",
              ));
      } else {
        const { error } = await supabase
          .from("quotations")
          .insert({ ...record, is_sent: false, is_ordered: false });
        databaseError = error;
      }
      if (databaseError) throw databaseError;

      if (oldPdfPath && oldPdfPath !== uploadedPath) {
        await supabase.storage.from("quotation-pdfs").remove([oldPdfPath]);
      }
      setSaveMessage(
        editingQuotationId
          ? `Quotation ${reference} revised successfully.`
          : `Quotation ${reference} created and PDF saved successfully.`,
      );
      setEditingQuotationId(null);
      try {
        window.localStorage.removeItem(quotationDraftKey);
      } catch {}
      setDraftSavedAt("");
      await loadQuotations();
      navigateQuotationMode(mode === "bulk-create" ? "bulk" : "all");
    } catch (error) {
      if (quotationSheetRef.current) quotationSheetRef.current.classList.remove("pdf-exporting");
      // Avoid leaving an orphaned PDF if the database insert failed.
      if (uploadedPath) {
        await supabase.storage.from("quotation-pdfs").remove([uploadedPath]);
      }
      setSaveMessage(error.message || "Could not create or update the quotation PDF.");
    } finally {
      setSaving(false);
    }
  }

  async function openQuotationPdf(pdfPath) {
    // Open the tab first: browsers block pop-ups opened after an await.
    const pdfWindow = window.open("", "_blank");
    if (!pdfWindow) {
      alert("Please allow pop-ups to open the PDF.");
      return;
    }
    pdfWindow.opener = null;

    const { data, error } = await supabase.storage
      .from("quotation-pdfs")
      .createSignedUrl(pdfPath, 60 * 5);
    if (error) {
      pdfWindow.close();
      alert("Could not open the PDF: " + error.message);
      return;
    }
    pdfWindow.location.href = data.signedUrl;
  }

  async function markQuotationSent(quotationId) {
    const { error } = await supabase
      .from("quotations")
      .update({ is_sent: true })
      .eq("id", quotationId);
    if (error) {
      setQuotationError(error.message);
      return;
    }
    await loadQuotations();
  }

  async function deleteQuotation(quotation) {
    const label = quotation.quotation_number || "this quotation";
    const company = quotation.company ? ` for ${quotation.company}` : "";
    const confirmed = window.confirm(
      `Permanently delete ${label}${company}?\n\nThis will remove the quotation and its order/production tracking data. This action cannot be undone.`,
    );
    if (!confirmed) return;

    setDeletingQuotationId(quotation.id);
    setQuotationError("");

    const { error } = await supabase.from("quotations").delete().eq("id", quotation.id);

    if (error) {
      setQuotationError(`Could not delete ${label}: ${error.message}`);
      setDeletingQuotationId(null);
      return;
    }

    // Remove the linked PDF from storage when one exists. The quotation row
    // is already deleted, so a storage cleanup failure should not restore it.
    if (quotation.pdf_path) {
      const { error: storageError } = await supabase.storage
        .from("quotation-pdfs")
        .remove([quotation.pdf_path]);
      if (storageError) {
        console.warn(
          "Quotation deleted, but its stored PDF could not be removed:",
          storageError.message,
        );
      }
    }

    setQuotations((current) => current.filter((q) => q.id !== quotation.id));
    setDeletingQuotationId(null);
  }

  // Bulk = saved from the bulk screen, or older quotations with more than one item.
  const isBulkQuotation = (q) =>
    Boolean(q.quotation_data?.isBulk) ||
    (Array.isArray(q.quotation_data?.items) && q.quotation_data.items.length > 1);

  const isFullyDispatched = (q) => {
    const allocated = (q.quotation_data?.items || []).filter((item) =>
      ["manufacturing", "trading"].includes(
        String(item.unitAllocation || "")
          .trim()
          .toLowerCase(),
      ),
    );
    return allocated.length > 0 && allocated.every((item) => Boolean(item.dispatchedAt));
  };
  const ongoingOrders = quotations.filter((q) => q.is_ordered && !isFullyDispatched(q));

  const visibleQuotations =
    mode === "orders"
      ? ongoingOrders
      : mode === "bulk"
        ? quotations.filter(isBulkQuotation)
        : quotations;

  const sortedVisibleQuotations = [...visibleQuotations].sort((a, b) => {
    if (quotationSort === "date-asc" || quotationSort === "date-desc") {
      const aDate = a.quotation_date || a.created_at || "";
      const bDate = b.quotation_date || b.created_at || "";
      return quotationSort === "date-asc" ? aDate.localeCompare(bDate) : bDate.localeCompare(aDate);
    }
    if (quotationSort === "company") {
      return (a.company || "").localeCompare(b.company || "");
    }
    if (quotationSort === "number") {
      return (a.quotation_number || "").localeCompare(b.quotation_number || "", undefined, {
        numeric: true,
      });
    }
    return 0;
  });

  /* ================================================================ */
  /* QUOTATION MANAGEMENT HOME                                        */
  /* ================================================================ */

  if (mode === "home") {
    return (
      <div className="quotation-page quotation-management-home">
        <div className="quotation-toolbar no-print">
          <div>
            <strong>H.S. MARTIN</strong>
            <span>Quotation Management</span>
          </div>

          <button type="button" className="quotation-secondary-button" onClick={onClose}>
            Close
          </button>
        </div>

        <main className="quotation-management-content">
          <div className="quotation-management-heading">
            <p>H.S. MARTIN</p>
            <h1>Quotation Management</h1>
            <span>Manage customer quotations in one place.</span>
          </div>

          <div className="quotation-management-cards">
            <button type="button" className="quotation-management-card" onClick={openAllQuotations}>
              <span className="quotation-management-icon">▤</span>
              <strong>All Quotations</strong>
              <span>View quotations that have already been saved.</span>
            </button>

            <button
              type="button"
              className="quotation-management-card"
              onClick={openBulkQuotations}
            >
              <span className="quotation-management-icon">▤</span>
              <strong>Bulk Quotations</strong>
              <span>View quotations containing multiple items or long product lists.</span>
            </button>

            <button type="button" className="quotation-management-card" onClick={openOrders}>
              <span className="quotation-management-icon">✓</span>
              <strong>Order Details</strong>
              <span>View confirmed orders and all products and item information.</span>
            </button>

            <button
              type="button"
              className="quotation-management-card"
              onClick={openUnitAllocation}
            >
              <span className="quotation-management-icon">▦</span>
              <strong>Unit Allocation</strong>
              <span>Assign each quotation item to Manufacturing or Trading.</span>
            </button>
          </div>
        </main>
      </div>
    );
  }

  /* ================================================================ */
  /* PRODUCTION QUEUE                                                  */
  /* ================================================================ */

  if (isEmployee && !["production", "dispatch"].includes(mode)) {
    return (
      <div className="quotation-page">
        <div className="quotation-message">You do not have access to this workspace.</div>
        <button type="button" onClick={onClose}>
          Back to Home
        </button>
      </div>
    );
  }

  if (mode === "production") {
    const productionRows = allocationQuotations.flatMap((quotation) => {
      const items = Array.isArray(quotation.quotation_data?.items)
        ? quotation.quotation_data.items
        : [];

      return items
        .map((item, index) => ({ ...item, sourceIndex: index }))
        .filter(
          (item) =>
            String(item.unitAllocation || "")
              .trim()
              .toLowerCase() === "manufacturing" && item.readyForDispatch !== true,
        )
        .map((item) => ({
          ...item,
          productionKey: `${quotation.id}:${item.id || item.sourceIndex}`,
          quotationId: quotation.id,
          quotationNumber: quotation.quotation_number || "—",
          isoNumber: quotation.iso_number || "Not assigned",
          quotationDate: quotation.quotation_date || quotation.created_at,
        }));
    });

    const filteredProductionRows = productionRows.filter((item) => {
      const term = allocationSearch.trim().toLowerCase();
      return (
        !term ||
        String(item.description || "")
          .toLowerCase()
          .includes(term) ||
        String(item.isoNumber || "")
          .toLowerCase()
          .includes(term)
      );
    });

    return (
      <div className="quotation-page production-queue-page">
        <div className="quotation-toolbar no-print production-toolbar">
          <div>
            <strong>H.S. MARTIN</strong>
            <span>Production Queue</span>
          </div>
          <div className="quotation-toolbar-actions">
            <button type="button" className="quotation-secondary-button" onClick={goBack}>
              Back
            </button>
            <button type="button" className="quotation-secondary-button" onClick={onClose}>
              Main Home
            </button>
          </div>
        </div>

        <main className="quotation-list-content production-content">
          <div
            className="production-heading"
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "end",
              gap: 16,
              flexWrap: "wrap",
            }}
          >
            <div>
              <h1 style={{ marginBottom: 6 }}>Production Queue</h1>
              {quotationError && <p role="alert">{quotationError}</p>}
            </div>
            <div
              style={{
                background: "#eaf3f9",
                border: "1px solid #c8deed",
                borderRadius: 10,
                padding: "12px 18px",
                minWidth: 130,
              }}
            >
              <div style={{ fontSize: 12, color: "#52687d" }}>Items in production</div>
              <strong style={{ fontSize: 25, color: "#174b68" }}>
                {filteredProductionRows.length}
              </strong>
            </div>
          </div>

          <input
            type="search"
            value={allocationSearch}
            onChange={(event) => setAllocationSearch(event.target.value)}
            placeholder="Search ISO number or product..."
            style={{
              width: "100%",
              maxWidth: 480,
              boxSizing: "border-box",
              margin: "18px 0",
              padding: "11px 13px",
              border: "1px solid #cbd5e1",
              borderRadius: 8,
            }}
          />

          {allocationLoading ? (
            <div className="quotation-message">Loading production items...</div>
          ) : filteredProductionRows.length === 0 ? (
            <div className="quotation-empty-state">
              <h3>No production items yet</h3>
              <p>When you assign a quotation item to Manufacturing, it will appear here.</p>
            </div>
          ) : (
            <div className="quotation-list-table-wrap">
              <table className="quotation-list-table">
                <thead>
                  <tr>
                    <th>ISO Job No.</th>
                    <th>Product / Item</th>
                    <th>Quantity</th>
                    <th>Unit</th>
                    <th>Due Date</th>
                    <th>Extra Specifications</th>
                    <th>Production Status</th>
                    <th>Dispatch</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredProductionRows.map((item) => {
                    const quotation = allocationQuotations.find((q) => q.id === item.quotationId);
                    const status = item.productionStatus || "Work in Progress";
                    const saving =
                      allocationSavingId ===
                      (isEmployee
                        ? String(item.quotationId)
                        : `${item.quotationId}:${item.id || `legacy-${item.sourceIndex}`}`);
                    return (
                      <tr key={item.productionKey}>
                        <td>
                          <strong>{item.isoNumber}</strong>
                        </td>
                        <td>{item.description || "—"}</td>
                        <td>{item.quantity ?? "—"}</td>
                        <td>{item.unit || "—"}</td>
                        <td>{item.dueDate || "—"}</td>
                        <td>{item.extraSpecifications || "—"}</td>
                        <td>
                          <select
                            className={`production-status-select ${status === "Quality Check" ? "status-quality" : status === "Packing" ? "status-packing" : "status-progress"}`}
                            value={status}
                            disabled={saving}
                            onChange={(event) => {
                              const nextStatus = event.target.value;
                              if (quotation)
                                saveAllocationItemField(
                                  quotation,
                                  item.id,
                                  item.sourceIndex,
                                  "productionStatus",
                                  nextStatus,
                                );
                            }}
                          >
                            <option value="Work in Progress">Work in Progress</option>
                            <option value="Quality Check">Quality Check</option>
                            <option value="Packing">Packing</option>
                          </select>
                        </td>
                        <td style={{ whiteSpace: "nowrap" }}>
                          <button
                            type="button"
                            className="production-ready-button"
                            disabled={saving || status !== "Packing"}
                            title={
                              status !== "Packing"
                                ? "Move the item to Packing first"
                                : "Move item to Dispatch"
                            }
                            onClick={() => {
                              if (
                                quotation &&
                                window.confirm(
                                  "Move this item to Dispatch? It will be removed from Production Queue.",
                                )
                              ) {
                                saveAllocationItemField(
                                  quotation,
                                  item.id,
                                  item.sourceIndex,
                                  "readyForDispatch",
                                  true,
                                );
                              }
                            }}
                          >
                            Ready for Dispatch
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </main>
      </div>
    );
  }

  /* ================================================================ */
  /* DISPATCH WORKSPACE                                                */
  /* Items are included only after being marked in Production Queue.   */
  /* ================================================================ */

  if (mode === "dispatch") {
    // Build one dispatch order per quotation (or per ISO job for employees).
    // Keep every allocated order visible in Dispatch until it is fully
    // dispatched. Incomplete orders remain here with an explicit warning.
    const dispatchGroups = new Map();
    allocationQuotations.forEach((quotation) => {
      const items = Array.isArray(quotation.quotation_data?.items)
        ? quotation.quotation_data.items
        : [];
      items.forEach((item, index) => {
        const isoNumber = quotation.iso_number || "Not assigned";
        // Employee jobs without an ISO number are not merged together.
        const groupKey =
          isEmployee && quotation.iso_number ? `iso:${isoNumber}` : `quotation:${quotation.id}`;
        if (!dispatchGroups.has(groupKey)) {
          dispatchGroups.set(groupKey, {
            dispatchKey: groupKey,
            quotationId: quotation.id,
            isoNumber,
            quotationNumber: quotation.quotation_number || "—",
            items: [],
          });
        }
        dispatchGroups.get(groupKey).items.push({
          ...item,
          sourceIndex: index,
          sourceQuotation: quotation,
          itemKey: `${quotation.id}:${item.id || index}`,
        });
      });
    });

    const isAllocated = (item) =>
      ["manufacturing", "trading"].includes(
        String(item.unitAllocation || "")
          .trim()
          .toLowerCase(),
      );
    const isDispatched = (order) =>
      order.items.filter(isAllocated).every((item) => Boolean(item.dispatchedAt));
    const isComplete = (order) =>
      order.items.every((item) => isAllocated(item) && item.readyForDispatch === true);

    // Orders with nothing allocated yet are not part of dispatch.
    const allDispatchOrders = Array.from(dispatchGroups.values()).filter((order) =>
      order.items.some(isAllocated),
    );
    // Employee jobs are separate rows (loaded newest first): put them back oldest first.
    if (isEmployee) {
      allDispatchOrders.forEach((order) =>
        order.items.sort((a, b) =>
          String(a.sourceQuotation.created_at || "").localeCompare(
            String(b.sourceQuotation.created_at || ""),
          ),
        ),
      );
    }
    const dispatchOrders = allDispatchOrders.filter(
      (order) => !isDispatched(order) && order.items.some((item) => item.readyForDispatch === true),
    );
    const dispatchedOrders = allDispatchOrders.filter(isDispatched).sort((a, b) => {
      const aDate =
        a.items
          .map((item) => item.dispatchedAt || "")
          .sort()
          .at(-1) || "";
      const bDate =
        b.items
          .map((item) => item.dispatchedAt || "")
          .sort()
          .at(-1) || "";
      return bDate.localeCompare(aDate);
    });

    const orderMatchesSearch = (order) => {
      const term = allocationSearch.trim().toLowerCase();
      return (
        !term ||
        String(order.isoNumber || "")
          .toLowerCase()
          .includes(term) ||
        order.items.some((item) =>
          String(item.description || "")
            .toLowerCase()
            .includes(term),
        )
      );
    };
    const filteredDispatchOrders = dispatchOrders.filter(orderMatchesSearch);
    const filteredDispatchedOrders = dispatchedOrders.filter(orderMatchesSearch);
    const getOrderDetails = (order) =>
      dispatchDrafts[order.dispatchKey] ||
      order.items.find(
        (item) => item.dispatchDetails && Object.values(item.dispatchDetails).some(Boolean),
      )?.dispatchDetails ||
      {};
    const updateOrderDraft = (order, field, value) => {
      setDispatchDrafts((current) => ({
        ...current,
        [order.dispatchKey]: {
          ...getOrderDetails(order),
          [field]: value,
        },
      }));
    };

    const orderIsFullyReady = (order) =>
      Array.isArray(order?.items) && order.items.length > 0 && isComplete(order);

    const sendDispatchItemBack = async (item) => {
      if (!item || item.dispatchedAt || !item.sourceQuotation?.id) return;

      const allocation = String(item.unitAllocation || "")
        .trim()
        .toLowerCase();
      const allocationName = allocation === "trading" ? "Trading Queue" : "Production Queue";
      if (
        !window.confirm(
          `Send this item back to ${allocationName}? The order will be marked incomplete until this item is ready again.`,
        )
      )
        return;

      const quotationId = item.sourceQuotation.id;
      const savingKey = String(quotationId);
      setAllocationSavingId(savingKey);

      try {
        // Always edit the latest database version, and identify the original
        // quotation item by its stable ID (using its original array index only
        // as a fallback for legacy items without IDs).
        const { data: latest, error: readError } = await supabase
          .from("quotations")
          .select(
            "id, quotation_number, iso_number, company, customer_name, quotation_date, created_at, quotation_data",
          )
          .eq("id", quotationId)
          .single();

        if (readError || !latest) {
          throw new Error(readError?.message || "Could not load the latest order.");
        }

        const currentData = latest.quotation_data || {};
        const currentItems = Array.isArray(currentData.items) ? currentData.items : [];
        let targetIndex = -1;

        if (item.id !== undefined && item.id !== null && item.id !== "") {
          targetIndex = currentItems.findIndex(
            (currentItem) => String(currentItem.id) === String(item.id),
          );
        }
        if (targetIndex < 0 && Number.isInteger(item.sourceIndex) && item.sourceIndex >= 0) {
          const indexedItem = currentItems[item.sourceIndex];
          if (
            indexedItem &&
            (!item.id || !indexedItem.id || String(indexedItem.id) === String(item.id))
          ) {
            targetIndex = item.sourceIndex;
          }
        }

        if (targetIndex < 0) {
          throw new Error(
            "Could not match this item to the latest quotation. Refresh Dispatch and try again.",
          );
        }

        const targetItem = currentItems[targetIndex];
        const latestAllocation = String(targetItem.unitAllocation || "")
          .trim()
          .toLowerCase();
        if (!["manufacturing", "trading"].includes(latestAllocation)) {
          throw new Error("This item no longer has a Manufacturing or Trading allocation.");
        }

        const updatedItems = currentItems.map((currentItem, index) =>
          index === targetIndex
            ? { ...currentItem, readyForDispatch: false, dispatchedAt: null }
            : currentItem,
        );
        const updatedQuotationData = { ...currentData, items: updatedItems };

        // Select the updated row back from Supabase. This confirms that the
        // write succeeded before changing the visible Dispatch / Queue state.
        const { data: saved, error: updateError } = await supabase
          .from("quotations")
          .update({ quotation_data: updatedQuotationData })
          .eq("id", quotationId)
          .select(
            "id, quotation_number, iso_number, company, customer_name, quotation_date, created_at, quotation_data",
          )
          .single();

        if (updateError || !saved) {
          throw new Error(updateError?.message || "Supabase did not return the updated order.");
        }

        setAllocationQuotations((current) =>
          current.map((quotation) => (quotation.id === quotationId ? saved : quotation)),
        );
      } catch (error) {
        alert("Could not send the item back: " + (error?.message || "Please try again."));
      } finally {
        setAllocationSavingId("");
      }
    };

    const saveDispatchOrder = async (order, markDispatched = false) => {
      const details = getOrderDetails(order);
      let latestAdminQuotation = null;

      // Admin dispatch must validate against the latest database record, not
      // potentially stale React state (for example, after a queue update).
      if (markDispatched && !isEmployee) {
        const { data, error } = await supabase
          .from("quotations")
          .select("id, quotation_data, quotation_number, iso_number")
          .eq("id", order.quotationId)
          .single();

        if (error || !data) {
          alert("Could not verify the latest order status. Please refresh and try again.");
          return;
        }

        latestAdminQuotation = data;
        const latestItems = Array.isArray(data.quotation_data?.items)
          ? data.quotation_data.items
          : [];
        const allAllocatedItemsReady =
          latestItems.length > 0 &&
          latestItems.every((item) => isAllocated(item) && item.readyForDispatch === true);

        if (!allAllocatedItemsReady) {
          alert(
            "Order incomplete: every item must be allocated and marked Ready for Dispatch before the order can be dispatched.",
          );
          setAllocationQuotations((current) =>
            current.map((q) => (q.id === data.id ? { ...q, ...data } : q)),
          );
          return;
        }
      }

      if (markDispatched && !orderIsFullyReady(order)) {
        alert(
          "This order cannot be dispatched until every item is allocated and marked Ready for Dispatch.",
        );
        return;
      }
      if (markDispatched && !details.dispatchDate) {
        alert("Please enter the dispatch date in Dispatch Details before dispatching this order.");
        setExpandedDispatchKey(order.dispatchKey);
        return;
      }

      const savingKey = isEmployee ? order.dispatchKey : String(order.quotationId);

      // Admin dispatch is finalized by a Supabase RPC that locks the quotation,
      // validates every Manufacturing and Trading item, and updates the complete
      // order atomically. The client-side check above is only an early warning.
      if (markDispatched && !isEmployee) {
        setAllocationSavingId(savingKey);
        const { error } = await supabase.rpc("dispatch_quotation_if_ready", {
          p_quotation_id: order.quotationId,
          p_dispatch_date: details.dispatchDate,
          p_dispatch_details: details,
        });
        setAllocationSavingId("");

        if (error) {
          const message = String(error.message || "");
          if (message.toLowerCase().includes("order incomplete")) {
            alert("Order incomplete: every item must be allocated and marked Ready for Dispatch.");
          } else {
            alert("Could not dispatch order: " + (message || "Please try again."));
          }
          const { data } = await supabase
            .from("quotations")
            .select(
              "id, quotation_number, iso_number, company, customer_name, quotation_date, created_at, quotation_data",
            )
            .eq("id", order.quotationId)
            .single();
          if (data)
            setAllocationQuotations((current) => current.map((q) => (q.id === data.id ? data : q)));
          return;
        }

        const { data: refreshed, error: refreshError } = await supabase
          .from("quotations")
          .select(
            "id, quotation_number, iso_number, company, customer_name, quotation_date, created_at, quotation_data",
          )
          .eq("id", order.quotationId)
          .single();
        if (!refreshError && refreshed) {
          setAllocationQuotations((current) =>
            current.map((q) => (q.id === refreshed.id ? refreshed : q)),
          );
        }
        setExpandedDispatchKey("");
        setDispatchView("dispatched");
        setDispatchDrafts((current) => ({ ...current, [order.dispatchKey]: details }));
        return;
      }

      setAllocationSavingId(savingKey);
      let saved = true;

      if (isEmployee) {
        // Employee jobs are stored one row per job, so update every row in this
        // ISO order. The date and dispatch details are shared across the consignment.
        for (const item of order.items) {
          const rowQuotation = item.sourceQuotation;
          const detailsSaved = await saveAllocationItemField(
            rowQuotation,
            item.id,
            item.sourceIndex,
            "dispatchDetails",
            details,
          );
          if (detailsSaved === false) {
            saved = false;
            break;
          }
          if (markDispatched) {
            const dateSaved = await saveAllocationItemField(
              rowQuotation,
              item.id,
              item.sourceIndex,
              "dispatchedAt",
              details.dispatchDate,
            );
            if (dateSaved === false) {
              saved = false;
              break;
            }
          }
        }
      } else {
        const quotation =
          latestAdminQuotation || allocationQuotations.find((q) => q.id === order.quotationId);
        if (!quotation) {
          saved = false;
        } else {
          const currentData = quotation.quotation_data || {};
          const currentItems = Array.isArray(currentData.items) ? currentData.items : [];
          const orderIndexes = new Set(
            markDispatched && latestAdminQuotation
              ? currentItems.flatMap((item, index) =>
                  ["manufacturing", "trading"].includes(
                    String(item.unitAllocation || "")
                      .trim()
                      .toLowerCase(),
                  )
                    ? [index]
                    : [],
                )
              : order.items.map((item) => item.sourceIndex),
          );
          const updatedItems = currentItems.map((item, index) =>
            orderIndexes.has(index)
              ? {
                  ...item,
                  dispatchDetails: details,
                  ...(markDispatched ? { dispatchedAt: details.dispatchDate } : {}),
                }
              : item,
          );
          const updatedQuotationData = { ...currentData, items: updatedItems };
          setAllocationQuotations((current) =>
            current.map((q) =>
              q.id === quotation.id ? { ...q, quotation_data: updatedQuotationData } : q,
            ),
          );
          const { error } = await supabase
            .from("quotations")
            .update({ quotation_data: updatedQuotationData })
            .eq("id", quotation.id);
          if (error) {
            saved = false;
            alert("Could not save dispatch order: " + error.message);
            const { data } = await supabase
              .from("quotations")
              .select(
                "id, quotation_number, iso_number, company, customer_name, quotation_date, created_at, quotation_data",
              )
              .eq("id", quotation.id)
              .single();
            if (data)
              setAllocationQuotations((current) =>
                current.map((q) => (q.id === quotation.id ? data : q)),
              );
          }
        }
      }

      setAllocationSavingId("");
      if (saved) {
        setExpandedDispatchKey("");
        if (markDispatched) {
          setDispatchView("dispatched");
          setDispatchDrafts((current) => ({ ...current, [order.dispatchKey]: details }));
        }
      }
    };

    const returnFromDispatched = async (order) => {
      if (!window.confirm(`Return order ${order.isoNumber} from Dispatched to Orders in Dispatch?`))
        return;
      const savingKey = isEmployee ? order.dispatchKey : String(order.quotationId);

      if (isEmployee) {
        for (const item of order.items) {
          const done = await saveAllocationItemField(
            item.sourceQuotation,
            item.id,
            item.sourceIndex,
            "dispatchedAt",
            null,
          );
          if (done === false) return;
        }
      } else {
        setAllocationSavingId(savingKey);
        const { data: latest, error: readError } = await supabase
          .from("quotations")
          .select("quotation_data")
          .eq("id", order.quotationId)
          .single();
        let message = readError?.message || (latest ? "" : "Order not found.");

        if (!message) {
          const quotationData = {
            ...latest.quotation_data,
            items: (latest.quotation_data?.items || []).map((item) => ({
              ...item,
              dispatchedAt: null,
            })),
          };
          const { data: saved, error } = await supabase
            .from("quotations")
            .update({ quotation_data: quotationData })
            .eq("id", order.quotationId)
            .select("id");
          message =
            error?.message || (saved?.length ? "" : "The database did not accept the change.");
          if (!message) {
            setAllocationQuotations((current) =>
              current.map((q) =>
                q.id === order.quotationId ? { ...q, quotation_data: quotationData } : q,
              ),
            );
          }
        }

        setAllocationSavingId("");
        if (message) {
          alert("Could not return the order: " + message);
          return;
        }
      }

      setExpandedDispatchKey("");
      setDispatchView("ready");
    };

    const markOrderAsDispatched = (order) => {
      if (!orderIsFullyReady(order)) {
        alert(
          "This order cannot be dispatched until every item is allocated and marked Ready for Dispatch.",
        );
        return;
      }
      const details = getOrderDetails(order);
      if (!details.dispatchDate) {
        alert("Please enter the dispatch date in Dispatch Details before dispatching this order.");
        setExpandedDispatchKey(order.dispatchKey);
        return;
      }
      const itemCount = order.items.length;
      if (
        window.confirm(
          `Dispatch the complete order ${order.isoNumber} containing ${itemCount} item${itemCount === 1 ? "" : "s"} as one consignment?`,
        )
      ) {
        saveDispatchOrder(order, true);
      }
    };

    const renderOrderCard = (order, dispatched = false) => {
      const details = getOrderDetails(order);
      const expanded = expandedDispatchKey === order.dispatchKey;
      const saving =
        allocationSavingId === (isEmployee ? order.dispatchKey : String(order.quotationId));
      const dispatchDate = order.items.find((item) => item.dispatchedAt)?.dispatchedAt || "—";
      return (
        <section
          key={order.dispatchKey}
          style={{
            marginBottom: 18,
            border: "1px solid #dbe3ec",
            borderRadius: 12,
            overflow: "hidden",
            background: "#fff",
          }}
        >
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              gap: 12,
              flexWrap: "wrap",
              padding: "14px 16px",
              background: dispatched ? "#f0fdf4" : orderIsFullyReady(order) ? "#eff6ff" : "#fff7ed",
              borderBottom: "1px solid #dbe3ec",
            }}
          >
            <div>
              <strong style={{ color: dispatched ? "#166534" : "#1e40af", fontSize: 16 }}>
                {order.isoNumber}
              </strong>
              <div style={{ color: "#64748b", fontSize: 12, marginTop: 3 }}>
                {dispatched ? (
                  "Dispatched order"
                ) : orderIsFullyReady(order) ? (
                  "Complete order"
                ) : (
                  <strong style={{ color: "#b45309", fontSize: 14, fontWeight: 800 }}>
                    INCOMPLETE
                  </strong>
                )}{" "}
                · {order.items.length} items · Production and Trading
              </div>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              {dispatched && (
                <span style={{ color: "#166534", fontWeight: 700, fontSize: 13 }}>
                  Dispatched: {dispatchDate}
                </span>
              )}
              <button
                type="button"
                className="dispatch-return-button"
                onClick={() => setExpandedDispatchKey(expanded ? "" : order.dispatchKey)}
              >
                {expanded
                  ? "Close Details"
                  : dispatched
                    ? "View Details"
                    : "Enter Dispatch Details"}
              </button>
              {dispatched && (
                <button
                  type="button"
                  className="dispatch-return-button"
                  disabled={saving}
                  onClick={() => returnFromDispatched(order)}
                >
                  Return from Dispatched
                </button>
              )}
              {!dispatched && (
                <button
                  type="button"
                  className="dispatch-return-button"
                  disabled={saving || !orderIsFullyReady(order)}
                  title={
                    !orderIsFullyReady(order)
                      ? "Order incomplete: all Production and Trading items must be ready"
                      : "Dispatch the complete order"
                  }
                  onClick={() => markOrderAsDispatched(order)}
                >
                  Dispatch Complete Order
                </button>
              )}
            </div>
          </div>
          <div className="quotation-list-table-wrap">
            <table className="quotation-list-table">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Product / Item</th>
                  <th>Allocation</th>
                  <th>Quantity</th>
                  <th>Unit</th>
                  <th>Due Date</th>
                  <th>Extra Specifications</th>
                  {!dispatched && (
                    <>
                      <th>Status</th>
                      <th>Action</th>
                    </>
                  )}
                </tr>
              </thead>
              <tbody>
                {order.items.map((item, index) => (
                  <tr key={item.itemKey}>
                    <td>{(isEmployee ? index : item.sourceIndex) + 1}</td>
                    <td>{item.description || "—"}</td>
                    <td>
                      {isAllocated(item)
                        ? String(item.unitAllocation).trim().toLowerCase() === "trading"
                          ? "Trading"
                          : "Production"
                        : "—"}
                    </td>
                    <td>{item.quantity ?? "—"}</td>
                    <td>{item.unit || "—"}</td>
                    <td>{item.dueDate || "—"}</td>
                    <td>{item.extraSpecifications || "—"}</td>
                    {!dispatched && (
                      <>
                        <td
                          style={{
                            fontWeight: 700,
                            color: item.readyForDispatch === true ? "#166534" : "#b45309",
                          }}
                        >
                          {item.readyForDispatch === true ? "Ready" : "Not ready"}
                        </td>
                        <td>
                          {item.readyForDispatch === true && (
                            <button
                              type="button"
                              className="dispatch-return-button"
                              disabled={
                                saving ||
                                allocationSavingId ===
                                  String(item.sourceQuotation?.id || item.quotationId)
                              }
                              onClick={() => sendDispatchItemBack(item)}
                            >
                              Send Back
                            </button>
                          )}
                        </td>
                      </>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {expanded && (
            <div
              style={{
                background: "#f8fafc",
                borderTop: "1px solid #dbe3ec",
                padding: 16,
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit,minmax(190px,1fr))",
                gap: 12,
              }}
            >
              <label style={{ display: "grid", gap: 5, fontSize: 13 }}>
                Dispatch Date
                <input
                  disabled={dispatched}
                  type="date"
                  value={
                    details.dispatchDate || dispatchDate === "—"
                      ? details.dispatchDate || ""
                      : dispatchDate
                  }
                  onChange={(e) => updateOrderDraft(order, "dispatchDate", e.target.value)}
                />
              </label>
              <label style={{ display: "grid", gap: 5, fontSize: 13 }}>
                Transporter / Courier
                <input
                  disabled={dispatched}
                  value={details.transporter || ""}
                  onChange={(e) => updateOrderDraft(order, "transporter", e.target.value)}
                  placeholder="Transporter name"
                />
              </label>
              <label style={{ display: "grid", gap: 5, fontSize: 13 }}>
                Vehicle Number
                <input
                  disabled={dispatched}
                  value={details.vehicleNumber || ""}
                  onChange={(e) => updateOrderDraft(order, "vehicleNumber", e.target.value)}
                  placeholder="e.g. KA 03 AB 1234"
                />
              </label>
              <label style={{ display: "grid", gap: 5, fontSize: 13 }}>
                LR / Docket Number
                <input
                  disabled={dispatched}
                  value={details.lrNumber || ""}
                  onChange={(e) => updateOrderDraft(order, "lrNumber", e.target.value)}
                  placeholder="LR or docket number"
                />
              </label>
              <label style={{ display: "grid", gap: 5, fontSize: 13 }}>
                Number of Packages
                <input
                  disabled={dispatched}
                  type="number"
                  min="0"
                  value={details.packages || ""}
                  onChange={(e) => updateOrderDraft(order, "packages", e.target.value)}
                  placeholder="Packages"
                />
              </label>
              <label style={{ display: "grid", gap: 5, fontSize: 13 }}>
                Remarks
                <input
                  disabled={dispatched}
                  value={details.remarks || ""}
                  onChange={(e) => updateOrderDraft(order, "remarks", e.target.value)}
                  placeholder="Optional remarks"
                />
              </label>
              {!dispatched && (
                <div
                  style={{
                    gridColumn: "1 / -1",
                    display: "flex",
                    justifyContent: "flex-end",
                    gap: 8,
                  }}
                >
                  <button
                    type="button"
                    className="dispatch-return-button"
                    disabled={saving}
                    onClick={() => saveDispatchOrder(order, false)}
                  >
                    Save Dispatch Details
                  </button>
                </div>
              )}
            </div>
          )}
        </section>
      );
    };

    return (
      <div className="quotation-page production-queue-page dispatch-queue-page">
        <div className="quotation-toolbar no-print production-toolbar">
          <div>
            <strong>H.S. MARTIN</strong>
            <span>Dispatch</span>
          </div>
          <div className="quotation-toolbar-actions">
            <button type="button" className="quotation-secondary-button" onClick={goBack}>
              Back
            </button>
            <button type="button" className="quotation-secondary-button" onClick={onClose}>
              Main Home
            </button>
          </div>
        </div>
        <main className="quotation-list-content production-content">
          <div
            className="production-heading"
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "end",
              gap: 16,
              flexWrap: "wrap",
            }}
          >
            <div>
              <h1 style={{ marginBottom: 6 }}>Dispatch</h1>
              <p style={{ margin: 0, color: "#64748b" }}>
                An order stays marked INCOMPLETE until every Production and Trading item is ready.
                Dispatch the complete order as one consignment.
              </p>
            </div>
            <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
              <button
                type="button"
                onClick={() => setDispatchView("ready")}
                aria-pressed={dispatchView === "ready"}
                style={{
                  textAlign: "left",
                  cursor: "pointer",
                  background:
                    dispatchView === "ready"
                      ? "linear-gradient(135deg,#dbeafe,#eff6ff)"
                      : "#f8fafc",
                  border: dispatchView === "ready" ? "2px solid #3b82f6" : "1px solid #cbd5e1",
                  borderRadius: 12,
                  padding: "12px 18px",
                  minWidth: 145,
                }}
              >
                <div style={{ fontSize: 12, color: "#1d4ed8", fontWeight: 700 }}>
                  ORDERS IN DISPATCH
                </div>
                <strong style={{ fontSize: 26, color: "#1e40af" }}>{dispatchOrders.length}</strong>
              </button>
              <button
                type="button"
                onClick={() => setDispatchView("dispatched")}
                aria-pressed={dispatchView === "dispatched"}
                style={{
                  textAlign: "left",
                  cursor: "pointer",
                  background:
                    dispatchView === "dispatched"
                      ? "linear-gradient(135deg,#dcfce7,#f0fdf4)"
                      : "#f8fafc",
                  border: dispatchView === "dispatched" ? "2px solid #16a34a" : "1px solid #cbd5e1",
                  borderRadius: 12,
                  padding: "12px 18px",
                  minWidth: 145,
                }}
              >
                <div style={{ fontSize: 12, color: "#15803d", fontWeight: 700 }}>DISPATCHED</div>
                <strong style={{ fontSize: 26, color: "#166534" }}>
                  {dispatchedOrders.length}
                </strong>
              </button>
            </div>
          </div>
          <input
            type="search"
            value={allocationSearch}
            onChange={(event) => setAllocationSearch(event.target.value)}
            placeholder="Search ISO number or product..."
            style={{
              width: "100%",
              maxWidth: 480,
              boxSizing: "border-box",
              margin: "18px 0",
              padding: "11px 13px",
              border: "1px solid #cbd5e1",
              borderRadius: 8,
            }}
          />
          {dispatchView === "ready" && (
            <section style={{ marginBottom: 32 }}>
              <h2 style={{ margin: "8px 0 14px", fontSize: 20, color: "#1d4ed8" }}>
                Dispatch Orders
              </h2>
              {quotationError && <p role="alert">{quotationError}</p>}
              {allocationLoading ? (
                <div className="quotation-message">Loading dispatch orders...</div>
              ) : filteredDispatchOrders.length === 0 ? (
                <div className="quotation-empty-state">
                  <h3>No orders awaiting dispatch</h3>
                  <p>
                    An order appears here when at least one item is ready. It stays INCOMPLETE until
                    every item is ready.
                  </p>
                </div>
              ) : (
                filteredDispatchOrders.map((order) => renderOrderCard(order, false))
              )}
            </section>
          )}
          {dispatchView === "dispatched" && (
            <section>
              <h2 style={{ margin: "8px 0 14px", fontSize: 20, color: "#15803d" }}>Dispatched</h2>
              {filteredDispatchedOrders.length === 0 ? (
                <div className="quotation-empty-state">
                  <h3>No complete orders dispatched yet</h3>
                  <p>Orders dispatched as one consignment will appear here.</p>
                </div>
              ) : (
                filteredDispatchedOrders.map((order) => renderOrderCard(order, true))
              )}
            </section>
          )}
        </main>
      </div>
    );
  }

  /* ================================================================ */
  /* TRADING QUEUE                                                     */
  /* ================================================================ */

  if (mode === "trading") {
    const tradingRows = allocationQuotations.flatMap((quotation) => {
      const items = Array.isArray(quotation.quotation_data?.items)
        ? quotation.quotation_data.items
        : [];

      return items
        .map((item, index) => ({ ...item, sourceIndex: index }))
        .filter(
          (item) =>
            String(item.unitAllocation || "")
              .trim()
              .toLowerCase() === "trading" && item.readyForDispatch !== true,
        )
        .map((item) => ({
          ...item,
          tradingKey: `${quotation.id}:${item.id || item.sourceIndex}`,
          quotationId: quotation.id,
          isoNumber: quotation.iso_number || "Not assigned",
        }));
    });

    const filteredTradingRows = tradingRows.filter((item) => {
      const term = allocationSearch.trim().toLowerCase();
      return (
        !term ||
        String(item.description || "")
          .toLowerCase()
          .includes(term) ||
        String(item.isoNumber || "")
          .toLowerCase()
          .includes(term)
      );
    });

    return (
      <div className="quotation-page production-queue-page trading-queue-page">
        <div className="quotation-toolbar no-print production-toolbar">
          <div>
            <strong>H.S. MARTIN</strong>
            <span>Trading Queue</span>
          </div>
          <div className="quotation-toolbar-actions">
            <button type="button" className="quotation-secondary-button" onClick={goBack}>
              Back
            </button>
            <button type="button" className="quotation-secondary-button" onClick={onClose}>
              Main Home
            </button>
          </div>
        </div>

        <main className="quotation-list-content production-content">
          <div
            className="production-heading"
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "end",
              gap: 16,
              flexWrap: "wrap",
            }}
          >
            <div>
              <h1 style={{ marginBottom: 6 }}>Trading Queue</h1>
              {quotationError && <p role="alert">{quotationError}</p>}
            </div>
            <div
              style={{
                background: "#fffbeb",
                border: "1px solid #fde68a",
                borderRadius: 10,
                padding: "12px 18px",
                minWidth: 130,
              }}
            >
              <div style={{ fontSize: 12, color: "#854d0e" }}>Items in trading</div>
              <strong style={{ fontSize: 25, color: "#a16207" }}>
                {" "}
                {filteredTradingRows.length}{" "}
              </strong>
            </div>
          </div>

          <input
            type="search"
            value={allocationSearch}
            onChange={(event) => setAllocationSearch(event.target.value)}
            placeholder="Search ISO number or product..."
            style={{
              width: "100%",
              maxWidth: 480,
              boxSizing: "border-box",
              margin: "18px 0",
              padding: "11px 13px",
              border: "1px solid #cbd5e1",
              borderRadius: 8,
            }}
          />

          {allocationLoading ? (
            <div className="quotation-message">Loading trading items...</div>
          ) : filteredTradingRows.length === 0 ? (
            <div className="quotation-empty-state">
              <h3>No trading items yet</h3>
              <p>When you assign a quotation item to Trading, it will appear here.</p>
            </div>
          ) : (
            <div className="quotation-list-table-wrap">
              <table className="quotation-list-table">
                <thead>
                  <tr>
                    <th>ISO Job No.</th>
                    <th>Product / Item</th>
                    <th>Quantity</th>
                    <th>Unit</th>
                    <th>Due Date</th>
                    <th>Extra Specifications</th>
                    <th>Dispatch</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredTradingRows.map((item) => (
                    <tr key={item.tradingKey}>
                      <td>
                        <strong>{item.isoNumber}</strong>
                      </td>
                      <td>{item.description || "—"}</td>
                      <td>{item.quantity ?? "—"}</td>
                      <td>{item.unit || "—"}</td>
                      <td>{item.dueDate || "—"}</td>
                      <td>{item.extraSpecifications || "—"}</td>
                      <td>
                        <button
                          type="button"
                          className="production-ready-button"
                          disabled={
                            allocationSavingId ===
                            (isEmployee
                              ? String(item.quotationId)
                              : `${item.quotationId}:${item.id || `legacy-${item.sourceIndex}`}`)
                          }
                          onClick={() => {
                            const quotation = allocationQuotations.find(
                              (q) => q.id === item.quotationId,
                            );
                            if (quotation && window.confirm("Move this trading item to Dispatch?"))
                              saveAllocationItemField(
                                quotation,
                                item.id,
                                item.sourceIndex,
                                "readyForDispatch",
                                true,
                              );
                          }}
                        >
                          Ready for Dispatch
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </main>
      </div>
    );
  }

  /* ================================================================ */
  /* QUOTATION UNIT ALLOCATION                                         */
  /* ================================================================ */

  if (mode === "allocation") {
    const visibleAllocationQuotations = allocationQuotations.filter((quotation) => {
      const searchTerm = allocationSearch.trim().toLowerCase();
      const matchesSearch =
        !searchTerm ||
        String(quotation.quotation_number || "")
          .toLowerCase()
          .includes(searchTerm) ||
        String(quotation.company || "")
          .toLowerCase()
          .includes(searchTerm) ||
        String(quotation.customer_name || "")
          .toLowerCase()
          .includes(searchTerm);

      const items = Array.isArray(quotation.quotation_data?.items)
        ? quotation.quotation_data.items
        : [];
      const allocations = items.map((item) => item.unitAllocation || "");
      const hasAssigned = allocations.some(Boolean);
      const hasUnassigned = allocations.some((value) => !value);

      const matchesFilter =
        allocationFilter === "all" ||
        (allocationFilter === "unassigned" && hasUnassigned) ||
        (allocationFilter === "assigned" && items.length > 0 && hasAssigned && !hasUnassigned);

      return matchesSearch && matchesFilter;
    });

    return (
      <div className="quotation-page">
        <div className="quotation-toolbar no-print">
          <div>
            <strong>H.S. MARTIN</strong>
            <span>Quotation Unit Allocation</span>
          </div>
          <div className="quotation-toolbar-actions">
            <button type="button" className="quotation-secondary-button" onClick={goBack}>
              Back
            </button>
            <button
              type="button"
              className="quotation-secondary-button"
              onClick={() => navigateQuotationMode("home")}
            >
              Quotation Home
            </button>
            <button
              type="button"
              className="quotation-secondary-button"
              onClick={openUnitAllocation}
            >
              Refresh
            </button>
          </div>
        </div>

        <main className="quotation-list-content">
          <h1>Unit Allocation</h1>
          {quotationError && <div className="quotation-message">{quotationError}</div>}
          <p className="quotation-list-subtitle">
            Assign each quotation line item to Manufacturing or Trading. Changes save automatically.
          </p>

          <div style={{ display: "flex", gap: 10, flexWrap: "wrap", margin: "18px 0" }}>
            <input
              type="search"
              value={allocationSearch}
              onChange={(event) => setAllocationSearch(event.target.value)}
              placeholder="Search quotation number or company..."
              style={{
                flex: "1 1 260px",
                minWidth: 220,
                padding: "11px 13px",
                border: "1px solid #cbd5e1",
                borderRadius: 8,
              }}
            />
            <select
              value={allocationFilter}
              onChange={(event) => setAllocationFilter(event.target.value)}
              style={{
                minWidth: 180,
                padding: "11px 13px",
                border: "1px solid #cbd5e1",
                borderRadius: 8,
                background: "#fff",
              }}
            >
              <option value="all">All quotations</option>
              <option value="unassigned">Needs allocation</option>
              <option value="assigned">Fully assigned</option>
            </select>
          </div>

          {allocationLoading ? (
            <div className="quotation-message">Loading quotations...</div>
          ) : visibleAllocationQuotations.length === 0 ? (
            <div className="quotation-empty-state">
              <h3>No quotations found</h3>
              <p>Try changing the search or allocation filter.</p>
            </div>
          ) : (
            <div style={{ display: "grid", gap: 16 }}>
              {visibleAllocationQuotations.map((quotation) => {
                const items = Array.isArray(quotation.quotation_data?.items)
                  ? quotation.quotation_data.items
                  : [];
                const assignedCount = items.filter((item) =>
                  ["Manufacturing", "Trading"].includes(item.unitAllocation),
                ).length;

                return (
                  <article
                    key={quotation.id}
                    style={{
                      border: "1px solid #dbe4ec",
                      borderRadius: 12,
                      overflow: "hidden",
                      background: "#fff",
                    }}
                  >
                    <div
                      style={{
                        padding: "15px 18px",
                        background: "#eaf3f9",
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        gap: 12,
                        flexWrap: "wrap",
                      }}
                    >
                      <div>
                        <strong style={{ color: "#174b68" }}>
                          {quotation.iso_number || "ISO number generated on first assignment"}
                        </strong>
                        <div style={{ marginTop: 4, color: "#475569" }}>
                          {quotation.quotation_number || "Quotation"} ·{" "}
                          {quotation.company || quotation.customer_name || "No company"}
                        </div>
                      </div>
                      <span style={{ fontSize: 13, color: "#475569", fontWeight: 600 }}>
                        {assignedCount} / {items.length} items assigned
                      </span>
                    </div>

                    {items.length === 0 ? (
                      <p style={{ padding: 18, margin: 0, color: "#64748b" }}>
                        This quotation has no saved item details.
                      </p>
                    ) : (
                      <div style={{ overflowX: "auto" }}>
                        <table
                          style={{ width: "100%", minWidth: 1050, borderCollapse: "collapse" }}
                        >
                          <thead>
                            <tr style={{ background: "#f8fafc", textAlign: "left" }}>
                              <th style={{ padding: "11px 14px", minWidth: 180 }}>Item</th>
                              <th style={{ padding: "11px 14px", width: 100 }}>Quantity</th>
                              <th style={{ padding: "11px 14px", width: 200 }}>Allocation</th>
                              <th style={{ padding: "11px 14px", width: 155 }}>Due Date</th>
                              <th style={{ padding: "11px 14px", minWidth: 240 }}>
                                Extra Specifications
                              </th>
                            </tr>
                          </thead>
                          <tbody>
                            {items.map((item, index) => {
                              const itemKey = item.id || `legacy-${index}`;
                              const savingKey = `${quotation.id}:${item.id || `legacy-${index}`}`;
                              return (
                                <tr key={itemKey} style={{ borderTop: "1px solid #e2e8f0" }}>
                                  <td style={{ padding: "12px 14px", fontWeight: 600 }}>
                                    {item.description || `Item ${index + 1}`}
                                  </td>
                                  <td style={{ padding: "12px 14px" }}>{item.quantity ?? "—"}</td>
                                  <td style={{ padding: "9px 14px" }}>
                                    <select
                                      value={item.unitAllocation || ""}
                                      disabled={allocationSavingId === savingKey}
                                      onChange={(event) =>
                                        saveItemAllocation(
                                          quotation,
                                          item.id,
                                          index,
                                          event.target.value,
                                        )
                                      }
                                      style={{
                                        width: "100%",
                                        padding: "9px 10px",
                                        border: "1px solid #cbd5e1",
                                        borderRadius: 7,
                                        background: "#fff",
                                        color: "#1e293b",
                                      }}
                                    >
                                      <option value="">Unassigned</option>
                                      <option value="Manufacturing">Manufacturing</option>
                                      <option value="Trading">Trading</option>
                                    </select>
                                  </td>
                                  <td style={{ padding: "9px 14px" }}>
                                    <input
                                      type="date"
                                      value={item.dueDate || ""}
                                      disabled={allocationSavingId === savingKey}
                                      onChange={(event) =>
                                        saveAllocationItemField(
                                          quotation,
                                          item.id,
                                          index,
                                          "dueDate",
                                          event.target.value,
                                        )
                                      }
                                      style={{
                                        width: "100%",
                                        minWidth: 135,
                                        padding: "9px 8px",
                                        border: "1px solid #cbd5e1",
                                        borderRadius: 7,
                                        color: "#1e293b",
                                        background: "#fff",
                                      }}
                                      aria-label={`Due date for ${item.description || `item ${index + 1}`}`}
                                    />
                                  </td>
                                  <td style={{ padding: "9px 14px" }}>
                                    <textarea
                                      value={item.extraSpecifications || ""}
                                      disabled={allocationSavingId === savingKey}
                                      onChange={(event) => {
                                        const nextValue = event.target.value;
                                        setAllocationQuotations((current) =>
                                          current.map((q) => {
                                            if (q.id !== quotation.id) return q;
                                            const qData = q.quotation_data || {};
                                            const qItems = Array.isArray(qData.items)
                                              ? qData.items
                                              : [];
                                            return {
                                              ...q,
                                              quotation_data: {
                                                ...qData,
                                                items: qItems.map((existingItem, itemIndex) =>
                                                  (
                                                    item.id
                                                      ? existingItem.id === item.id
                                                      : itemIndex === index
                                                  )
                                                    ? {
                                                        ...existingItem,
                                                        extraSpecifications: nextValue,
                                                      }
                                                    : existingItem,
                                                ),
                                              },
                                            };
                                          }),
                                        );
                                      }}
                                      onBlur={(event) =>
                                        saveAllocationItemField(
                                          quotation,
                                          item.id,
                                          index,
                                          "extraSpecifications",
                                          event.target.value.trim(),
                                        )
                                      }
                                      placeholder="Add specifications..."
                                      rows={2}
                                      style={{
                                        width: "100%",
                                        minWidth: 220,
                                        resize: "vertical",
                                        padding: "8px 10px",
                                        border: "1px solid #cbd5e1",
                                        borderRadius: 7,
                                        color: "#1e293b",
                                        font: "inherit",
                                        fontSize: 13,
                                      }}
                                      aria-label={`Extra specifications for ${item.description || `item ${index + 1}`}`}
                                    />
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </main>
      </div>
    );
  }

  /* ================================================================ */
  /* ALL QUOTATIONS                                                   */
  /* ================================================================ */

  if (mode === "all" || mode === "bulk" || mode === "orders") {
    return (
      <div className="quotation-page">
        <div className="quotation-toolbar no-print">
          <div>
            <strong>H.S. MARTIN</strong>
            <span>Quotation Management</span>
          </div>

          <div className="quotation-toolbar-actions">
            <button type="button" className="quotation-secondary-button" onClick={goBack}>
              Back
            </button>
            <button
              type="button"
              className="quotation-secondary-button"
              onClick={openAllQuotations}
            >
              All Quotations
            </button>
            <button
              type="button"
              className="quotation-secondary-button"
              onClick={openBulkQuotations}
            >
              Bulk Quotations
            </button>
            <button type="button" className="quotation-secondary-button" onClick={openOrders}>
              Order Details ({ongoingOrders.length})
            </button>
            {mode === "bulk" ? (
              <button
                type="button"
                className="quotation-primary-button"
                onClick={openCreateBulkQuotation}
              >
                + Create Bulk Quotation
              </button>
            ) : (
              <button
                type="button"
                className="quotation-primary-button"
                onClick={openCreateQuotation}
              >
                + Create Quotation
              </button>
            )}
          </div>
        </div>

        <main className="quotation-list-content">
          <h1>
            {mode === "orders"
              ? "Order Details"
              : mode === "bulk"
                ? "Bulk Quotations"
                : "All Quotations"}
          </h1>
          <p className="quotation-list-subtitle">
            {mode === "orders"
              ? "Confirmed customer orders and their complete product information."
              : mode === "bulk"
                ? "Quotations containing multiple items or long product lists."
                : "Quotations saved in the CRM."}
          </p>

          <div className="quotation-list-controls no-print">
            <label htmlFor="quotation-sort">Sort quotations</label>
            <select
              id="quotation-sort"
              value={quotationSort}
              onChange={(e) => setQuotationSort(e.target.value)}
            >
              <option value="date-desc">Newest first</option>
              <option value="date-asc">Oldest first</option>
              <option value="company">Company name (A–Z)</option>
              <option value="number">Quotation number</option>
            </select>
          </div>

          {loadingQuotations ? (
            <div className="quotation-message">Loading quotations...</div>
          ) : quotationError ? (
            <div className="quotation-message">
              <p>{quotationError}</p>
              <button type="button" className="quotation-primary-button" onClick={loadQuotations}>
                Try again
              </button>
            </div>
          ) : visibleQuotations.length === 0 ? (
            <div className="quotation-empty-state">
              <h3>
                {mode === "orders"
                  ? "No orders marked yet"
                  : mode === "bulk"
                    ? "No bulk quotations yet"
                    : "No quotations saved yet"}
              </h3>
              <p>
                {mode === "orders"
                  ? "Tick Ordered beside a quotation when the customer places an order."
                  : mode === "bulk"
                    ? "Quotations created from the bulk screen appear here."
                    : "Create your first quotation to see it listed here."}
              </p>
              <button
                type="button"
                className="quotation-primary-button"
                onClick={mode === "bulk" ? openCreateBulkQuotation : openCreateQuotation}
              >
                {mode === "bulk" ? "Create Bulk Quotation" : "Create Quotation"}
              </button>
            </div>
          ) : (
            <div className="quotation-list-table-wrap">
              <table className="quotation-list-table">
                <thead>
                  <tr>
                    <th>Ref. No.</th>
                    <th>Company</th>
                    <th>Kind Attn</th>
                    <th>Date</th>
                    <th>Sent</th>
                    <th>Ordered</th>
                    <th>PDF</th>
                    {mode === "orders" && <th>All Item Details</th>}
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {sortedVisibleQuotations.map((q) => (
                    <tr key={q.id}>
                      <td>{q.quotation_number}</td>
                      <td>{q.company || "—"}</td>
                      <td>{q.customer_name || "—"}</td>
                      <td>{printDate(q.quotation_date) || "—"}</td>
                      <td>{q.is_sent ? "Sent" : "Not sent"}</td>
                      <td>
                        <label className="quotation-ordered-control">
                          <input
                            type="checkbox"
                            checked={Boolean(q.is_ordered)}
                            onChange={(e) => setQuotationOrdered(q.id, e.target.checked)}
                          />
                          {q.is_ordered ? "Ordered" : "Not ordered"}
                        </label>
                      </td>
                      <td>
                        <button
                          type="button"
                          className="quotation-link-button"
                          onClick={() =>
                            q.pdf_path ? openQuotationPdf(q.pdf_path) : editQuotation(q, true)
                          }
                        >
                          Print
                        </button>
                      </td>
                      {mode === "orders" && (
                        <td className="order-items-details-cell">
                          <details className="order-items-details">
                            <summary>
                              View all items (
                              {Array.isArray(q.quotation_data?.items)
                                ? q.quotation_data.items.length
                                : 0}
                              )
                            </summary>
                            <div className="order-items-details-content">
                              {Array.isArray(q.quotation_data?.items) &&
                              q.quotation_data.items.length > 0 ? (
                                <table className="order-items-details-table">
                                  <thead>
                                    <tr>
                                      <th>Description</th>
                                      <th>Quantity</th>
                                      <th>Rate</th>
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {q.quotation_data.items.map((item, itemIndex) => (
                                      <tr key={item.id || itemIndex}>
                                        <td>{item.description || "—"}</td>
                                        <td>{item.quantity ?? "—"}</td>
                                        <td>
                                          {item.rate === undefined || item.rate === null
                                            ? "—"
                                            : money(item.rate)}
                                        </td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              ) : (
                                <p>No item details are saved in this quotation.</p>
                              )}
                            </div>
                          </details>
                        </td>
                      )}
                      <td className="quotation-actions-cell">
                        <button
                          type="button"
                          className="quotation-link-button"
                          onClick={() =>
                            editQuotation(q, false, isBulkQuotation(q) ? "bulk-create" : "create")
                          }
                        >
                          Edit
                        </button>
                        {!q.is_sent && (
                          <button
                            type="button"
                            className="quotation-link-button"
                            onClick={() => markQuotationSent(q.id)}
                          >
                            Mark sent
                          </button>
                        )}
                        <button
                          type="button"
                          className="quotation-delete-button"
                          onClick={() => deleteQuotation(q)}
                          disabled={deletingQuotationId === q.id}
                          title="Permanently delete this quotation"
                        >
                          {deletingQuotationId === q.id ? "Deleting…" : "Delete"}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </main>
      </div>
    );
  }

  /* ================================================================ */
  /* CREATE QUOTATION (laid out like the H.S. Martin letter)          */
  /* ================================================================ */

  return (
    <div
      className={`quotation-page ql-page quotation-create-page ${mode === "bulk-create" ? "bulk-quotation-page" : ""}`}
    >
      <style>{`
        .quotation-create-page { background:#e8f3e8; min-height:100vh; }
        /* Standard and Bulk share the same visual design. Their only
           difference is the page arrangement used for Bulk PDF output. */
        .quotation-create-page.bulk-quotation-page { background:#e8f3e8; }
        .quotation-mode-indicator {
          max-width:1180px; margin:14px auto 0; padding:10px 14px;
          display:flex; align-items:center; gap:12px; border-radius:8px;
          border-left:5px solid #28734a; background:#f5fbf6;
          color:#24543a; box-sizing:border-box;
        }
        .quotation-mode-indicator .mode-tag {
          flex:0 0 auto; padding:5px 9px; border-radius:5px;
          background:#28734a; color:#fff; font-size:10px;
          font-weight:800; letter-spacing:.09em; text-transform:uppercase;
        }
        .quotation-mode-indicator strong { display:block; font-size:13px; }
        .quotation-mode-indicator small { display:block; margin-top:2px; font-size:11px; color:#54715e; }

        @media(max-width:850px) {
          .quotation-mode-indicator { margin:10px 10px 0; align-items:flex-start; }
        }
        .quotation-create-page .quotation-toolbar { position:sticky; top:0; z-index:20; background:#fff; border-bottom:1px solid #dce5f0; box-shadow:0 3px 14px rgba(15,35,65,.06); }
        .quotation-create-page .quotation-toolbar > div:first-child { display:flex; flex-direction:column; gap:3px; }
        .quotation-create-page .quotation-toolbar > div:first-child strong { letter-spacing:.08em; color:#15365b; }
        .quotation-create-page .quotation-toolbar > div:first-child span { color:#64748b; font-size:12px; }
        .quotation-create-page .quotation-toolbar-actions { display:flex; align-items:center; justify-content:flex-end; flex-wrap:wrap; gap:9px; }
        .quotation-create-overview { max-width:1180px; margin:24px auto 16px; padding:22px 26px; border:1px solid #dce6f2; border-radius:14px; background:linear-gradient(115deg,#fff 0%,#f5f9ff 100%); box-shadow:0 8px 24px rgba(25,55,90,.05); display:flex; justify-content:space-between; align-items:center; gap:24px; }
        .quotation-create-eyebrow { color:#3972ae; font-size:10px; font-weight:800; letter-spacing:.14em; }
        .quotation-create-overview h1 { margin:5px 0 4px; color:#173a61; font-size:25px; }
        .quotation-create-overview p { margin:0; color:#64748b; font-size:13px; }
        .quotation-create-steps { display:flex; align-items:center; gap:9px; color:#94a3b8; white-space:nowrap; font-size:12px; }
        .quotation-create-steps span { display:flex; align-items:center; gap:6px; }
        .quotation-create-steps b { color:#64748b; font-weight:600; }
        .quotation-create-steps .quotation-step-active { color:#fff; background:#245b91; border-radius:20px; padding:7px 11px; }
        .quotation-create-steps .quotation-step-active b { color:#fff; }
        .quotation-create-workspace { padding:0 18px 36px; }
        .quotation-create-page .quotation-customer-panel { max-width:1180px; margin:0 auto 18px; padding:20px 22px; border:1px solid #dce5f0; border-radius:12px; background:#fff; box-shadow:0 5px 18px rgba(15,35,65,.04); }
        .quotation-create-page .ql-panel-label { color:#183d64; font-size:12px; font-weight:800; letter-spacing:.06em; }
        .quotation-panel-hint { margin:7px 0 12px; color:#64748b; font-size:12px; line-height:1.5; }
        .quotation-create-page .ql-select { border:1px solid #d4deea; border-radius:8px; min-height:40px; background:#fbfdff; }
        .quotation-create-page .ql-panel-grid { margin-top:12px; }
        .quotation-required-label { display:block; margin:0 0 6px; color:#64748b; font-size:10px; font-weight:800; letter-spacing:.1em; }
        .quotation-required-label span { margin-left:7px; color:#b45309; font-size:9px; }
        .quotation-create-page .ql-sheet { margin:20px auto 0; box-shadow:0 10px 35px rgba(15,35,65,.12); }
        /* Keep the registered-office footer in normal document flow so it can
           never sit on top of the terms or authorised-signatory block. */
        /* Keep the sign-off above the registered-office footer. The footer
           sits at the bottom of the A4 letter when there is spare space, but
           remains in normal flow if the quotation content grows. */
        .quotation-create-page .ql-sheet {
          display: flex !important;
          flex-direction: column !important;
          min-height: 297mm !important;
          height: auto !important;
          overflow: visible !important;
          padding-bottom: 10mm !important;
        }
        /* A product row that ends a page is not a totals row. */
        .quotation-create-page .ql-table tbody tr:last-child:not([class]) td {
          background: transparent !important;
          color: #1f2933 !important;
          font-weight: 400 !important;
          border-top-width: 1px !important;
          padding-top: 7px !important;
          padding-bottom: 7px !important;
        }
        /* Bulk uses two deliberate A4 pages while retaining the same letterhead,
           typography, table and footer styles as Standard. */
        .bulk-quotation-page .ql-sheet {
          display:block !important;
          width:210mm !important;
          min-height:0 !important;
          height:auto !important;
          padding:0 !important;
          box-sizing:border-box !important;
          overflow:visible !important;
          background:transparent !important;
        }
        /* display:contents keeps Standard's existing document flow unchanged. */
        .quotation-letter-content,
        .quotation-details-content {
          display:contents;
        }
        /* Each Bulk block is one A4 page. It is a flex column so the
           sign-off + registered-office footer can be pinned to the bottom.
           The PDF is built by capturing each block separately, so the
           second letterhead always starts page 2. */
        .bulk-quotation-page .quotation-letter-content,
        .bulk-quotation-page .quotation-details-content {
          display:flex;
          flex-direction:column;
          width:210mm;
          min-height:297mm;
          box-sizing:border-box;
          padding:15mm 17mm 10mm;
          background:#fff;
          overflow:visible;
        }

        /* Page 2 letterhead. The page break itself is applied to the
           .quotation-details-content block (see @media print below), so the
           header has no break of its own. */
        .bulk-quotation-page .ql-repeated-letterhead {
          display:flex;
          break-inside:avoid !important;
          page-break-inside:avoid !important;
          margin-bottom:10mm;
        }
        .bulk-quotation-page .quotation-letter-closing {
          margin-bottom:10mm;
        }
        /* Pin sign-off + footer to the bottom of page 1 and page 2. */
        .bulk-quotation-page .quotation-letter-content .ql-footer-signoff,
        .bulk-quotation-page .quotation-details-content .ql-footer-signoff {
          margin-top:auto !important;
        }
        @media screen {
          .bulk-quotation-page .quotation-letter-content,
          .bulk-quotation-page .quotation-details-content {
            margin:0 auto 16px;
            box-shadow:0 10px 35px rgba(15,35,65,.12);
          }
        }
        @media print {
          .bulk-quotation-page .quotation-letter-content,
          .bulk-quotation-page .quotation-details-content {
            margin:0 !important;
            box-shadow:none !important;
          }
          .bulk-quotation-page .quotation-details-content {
            break-before:page;
            page-break-before:always;
          }
        }
        /* First-page letter spacing: separate the reference from the letterhead
           and give the customer/subject/body paragraphs a little more breathing room. */
        .quotation-create-page .quotation-letter-content .ql-letterhead {
          margin-bottom: 70px !important;
        }
        .quotation-create-page .quotation-letter-content .ql-ref {
          margin-bottom: 30px !important;
        }
        .quotation-create-page .quotation-letter-content .ql-address {
          margin-bottom: 26px !important;
        }
        .quotation-create-page .quotation-letter-content .ql-block {
          margin-bottom: 23px !important;
        }
        .quotation-create-page .quotation-letter-content .quotation-letter-closing {
          margin-bottom: 28px !important;
        }

        .quotation-create-page .ql-footer-signoff {
          display: flex !important;
          flex-direction: column !important;
          position: static !important;
          clear: both !important;
          float: none !important;
          width: 100% !important;
          height: auto !important;
          min-height: 0 !important;
          box-sizing: border-box !important;
          /* Keep the sign-off close to the final paragraph instead of
             pushing it to the bottom and leaving a large empty gap. */
          margin: 24px 0 0 !important;
          padding: 8px 0 0 !important;
          overflow: visible !important;
          page-break-inside: avoid !important;
          break-inside: avoid-page !important;
        }
        .quotation-create-page .ql-signoff {
          order: 1 !important;
          position: static !important;
          display: block !important;
          clear: both !important;
          float: none !important;
          margin: 8px 0 0 !important;
          page-break-inside: avoid !important;
          break-inside: avoid !important;
        }
        .quotation-create-page .ql-footer {
          order: 2 !important;
          position: static !important;
          display: block !important;
          clear: both !important;
          float: none !important;
          width: 100% !important;
          height: auto !important;
          min-height: 0 !important;
          box-sizing: border-box !important;
          margin: 12px 0 0 !important;
          padding: 8px 8px 0 !important;
          line-height: 1.3 !important;
          text-align: center !important;
          overflow: visible !important;
          z-index: auto !important;
          page-break-inside: avoid !important;
          break-inside: avoid !important;
        }
        @media print {
          .quotation-create-page .ql-sheet { min-height: 297mm !important; }
          .quotation-create-page .ql-footer-signoff { page-break-inside: avoid !important; break-inside: avoid-page !important; }
        }
        .quotation-create-page .quotation-save-message { max-width:1180px; margin:0 auto 14px; border-radius:9px; }
        @media(max-width:850px) {
          .quotation-create-overview { margin:14px 12px; padding:18px; flex-direction:column; align-items:flex-start; }
          .quotation-create-steps { flex-wrap:wrap; white-space:normal; }
          .quotation-create-workspace { padding:0 8px 24px; }
          .quotation-create-page .quotation-toolbar { position:static; }
          .quotation-create-page .quotation-toolbar-actions { justify-content:flex-start; }
        }
        @media print {
          .quotation-create-overview, .quotation-customer-panel { display:none !important; }
          .quotation-create-workspace { padding:0 !important; }
          .quotation-create-page { background:#fff !important; }
          .quotation-create-page .ql-sheet { box-shadow:none !important; margin:0 auto !important; }
        }
      `}</style>
      <div className="quotation-toolbar no-print">
        <div>
          <strong>H.S. MARTIN</strong>
          <span>
            {mode === "bulk-create"
              ? editingQuotationId
                ? "Edit Bulk Quotation"
                : "Create Bulk Quotation"
              : editingQuotationId
                ? "Edit Quotation"
                : "Create Quotation"}
          </span>
        </div>

        <div className="quotation-toolbar-actions">
          <button
            type="button"
            className="quotation-secondary-button"
            onClick={() => (mode === "bulk-create" ? openBulkQuotations() : goBack())}
          >
            {mode === "bulk-create" ? "Back to Bulk Quotations" : "Back"}
          </button>
          <button
            type="button"
            className="quotation-secondary-button"
            onClick={() => navigateQuotationMode("home")}
          >
            Quotation Home
          </button>
          <button
            type="button"
            className="quotation-secondary-button"
            onClick={previewQuotation}
            disabled={saving || previewing}
          >
            {previewing ? "Preparing Preview..." : "Print Preview"}
          </button>
          {editingQuotationId && (
            <button
              type="button"
              className="quotation-secondary-button"
              onClick={saveAsNewQuotation}
              disabled={saving || previewing}
            >
              Save as New Quote
            </button>
          )}
          <button
            type="button"
            className="quotation-primary-button"
            onClick={saveQuotation}
            disabled={saving || previewing}
          >
            {saving
              ? "Saving..."
              : editingQuotationId
                ? "Save Revised Quotation"
                : "Create & Save Quotation"}
          </button>
        </div>
      </div>

      <div
        className={`quotation-mode-indicator no-print ${mode === "bulk-create" ? "is-bulk" : "is-standard"}`}
      >
        <span className="mode-tag">
          {mode === "bulk-create" ? "Bulk workflow" : "Standard workflow"}
        </span>
        <div>
          <strong>
            {mode === "bulk-create" ? "Bulk Quotation Page" : "Standard Quotation Page"}
          </strong>
          <small>
            {mode === "bulk-create"
              ? "For quotations with multiple product line items or long product lists."
              : "For creating a regular customer quotation with a straightforward item list."}
          </small>
        </div>
      </div>

      {saveMessage && <div className="quotation-save-message no-print">{saveMessage}</div>}
      {(mode === "create" || mode === "bulk-create") && (
        <div
          className="no-print"
          style={{
            maxWidth: 1180,
            margin: "0 auto 10px",
            padding: "0 12px",
            color: "#39734a",
            fontSize: 12,
          }}
        >
          {draftSavedAt
            ? `Draft autosaved on this device at ${new Date(draftSavedAt).toLocaleTimeString()}`
            : "Autosaving draft…"}
        </div>
      )}

      <div className="quotation-create-workspace">
        {/* CUSTOMER PICKER (screen only) */}
        <div className="ql-panel no-print">
          <select
            className="ql-select"
            value={selectedVisitorId}
            onChange={(e) => chooseVisitor(e.target.value)}
            disabled={loadingVisitors}
          >
            <option value="">
              {loadingVisitors
                ? "Loading customers..."
                : "— New customer (type details in the letter) —"}
            </option>
            {visitors.map((visitor) => (
              <option key={visitor.id} value={visitor.id}>
                {visitor.company ? `${visitor.company} — ` : ""}
                {visitor.name || "Unnamed"}
              </option>
            ))}
          </select>
          {visitorsError && <p className="ql-error">Could not load customers: {visitorsError}</p>}

          <div className="ql-panel-grid">
            <label>
              Email (not printed)
              <input
                className="ql-select"
                value={customer.email}
                onChange={(e) => updateCustomer("email", e.target.value)}
              />
            </label>
            <label>
              Phone (not printed)
              <input
                className="ql-select"
                value={customer.phone}
                onChange={(e) => updateCustomer("phone", e.target.value)}
              />
            </label>
          </div>
        </div>

        {/* ============ THE LETTER ============ */}
        <main className="ql-sheet" ref={quotationSheetRef}>
          <div className="quotation-letter-content">
            {/* LETTERHEAD — H.S. MARTIN + AGI GROUP */}
            <header className="ql-letterhead">
              <div className="ql-brand-column">
                <div className="ql-logo-block">
                  <img src="/hsm-watermark.png" alt="H.S. Martin" className="ql-logo" />
                  <span className="ql-logo-text">H.S. MARTIN</span>
                </div>

                <img src={agiGroupLogo} alt="AGI Group" className="ql-agi-logo" />
              </div>

              <div className="ql-company">
                <h1>H.S. Martin Process Systems (India) Private Limited</h1>
                <p className="ql-formerly">
                  (Formerly Syrris Scientific Equipment Private Limited)
                </p>
                <p>No 1/2 Narayanaswamy Compound, FCI Road, Doorvaninagar Post,</p>
                <p>Bangalore 560016, INDIA</p>
                <p>Email: Sales@hsmartin-india.com</p>
              </div>
            </header>

            {/* REFERENCE + DATE */}
            <section className="ql-ref">
              <div className="ql-row">
                <TextField
                  value={reference}
                  onChange={(value) => {
                    setReference(value);
                    setReferenceEdited(true);
                  }}
                  className="ql-ref-input"
                />

                {referenceEdited && (
                  <button
                    type="button"
                    className="ql-link no-print"
                    onClick={() => setReferenceEdited(false)}
                  >
                    Reset to automatic
                  </button>
                )}
              </div>

              <div className="ql-row">
                <span>Date :&nbsp;</span>
                <input
                  type="date"
                  className="ql-input ql-date no-print"
                  value={quotationDate}
                  onChange={(e) => setQuotationDate(e.target.value)}
                />
                <span className="print-only">{printDate(quotationDate)}</span>
              </div>
            </section>

            {/* ADDRESSEE: company name and address in one editable field.
            The first line remains the company name in the database; all
            following lines remain the postal address. */}
            <section className="ql-address">
              <label className="quotation-required-label no-print">
                CUSTOMER NAME &amp; ADDRESS <span>* REQUIRED</span>
              </label>
              <AreaField
                value={
                  customer.address || customer.hasAddressLine
                    ? `${customer.company}\n${customer.address}`
                    : customer.company
                }
                onChange={(value) => {
                  const lines = value.split("\n");
                  updateCustomer("company", lines.shift() || "");
                  updateCustomer("hasAddressLine", lines.length > 0);
                  updateCustomer("address", lines.join("\n"));
                }}
                placeholder={
                  "Customer company name (required)\nStreet / building\nArea, city, state\nPIN code - Country"
                }
                rows={5}
              />
            </section>

            {/* SALUTATION, ATTENTION, SUBJECT */}
            <section className="ql-block">
              <TextField value={salutation} onChange={setSalutation} className="ql-short" />
            </section>

            <section className="ql-block ql-row">
              <span>Kind Attn:&nbsp;</span>
              <TextField
                value={customer.attention}
                onChange={(value) => updateCustomer("attention", value)}
                placeholder="[Contact Person Name]"
                className="ql-mid"
              />
              <span className="no-print">&nbsp;&nbsp;</span>
              <input
                className="ql-input ql-mid no-print"
                value={customer.designation}
                placeholder="Designation (optional)"
                onChange={(e) => updateCustomer("designation", e.target.value)}
              />
              {customer.designation && (
                <span className="print-only" style={{ marginLeft: -5 }}>
                  , {customer.designation.trim()}
                </span>
              )}
            </section>

            <section className="ql-block ql-row">
              <span>Sub:&nbsp;&nbsp;</span>
              <TextField value={subject} onChange={setSubject} className="ql-wide" />
            </section>

            <section className="ql-block">
              <AreaField value={intro} onChange={setIntro} rows={3} />
            </section>

            <section className="ql-block quotation-letter-closing">
              <AreaField value={closing} onChange={setClosing} rows={2} />
            </section>

            {/* Bulk page 1 also carries its own signatory block. Standard quotations keep one signatory at the end. */}
            {mode === "bulk-create" && (
              <div className="ql-footer-signoff ql-page-signoff">
                <section className="ql-block ql-signoff">
                  <p>Thanking You</p>
                  <p className="ql-gap">Yours truly,</p>
                  <p>
                    <strong>For H.S. Martin Process Systems (India) Private Limited</strong>
                  </p>
                  <img
                    src={hsmInsignia}
                    alt="Authorised signatory stamp"
                    style={{ display: "block", height: "85px", width: "auto", margin: "6px 0" }}
                  />
                  <p className="ql-signatory">Authorised Signatory</p>
                </section>
                <footer className="ql-footer">
                  Registered Office: Unit 607 E Ecstasy Business Park, JSD Road, Mulund West, Mumbai
                  400 080. CIN No: U29268MH2009PTC192974 | PAN : AANCS0966M | www.hs-martin.in
                </footer>
              </div>
            )}
          </div>

          <div className="quotation-details-content">
            {/* Bulk page 2 repeats the company letterhead so every printed page is independently branded. */}
            {mode === "bulk-create" && (
              <header className="ql-letterhead ql-repeated-letterhead">
                <div className="ql-brand-column">
                  <div className="ql-logo-block">
                    <img src="/hsm-watermark.png" alt="H.S. Martin" className="ql-logo" />
                    <span className="ql-logo-text">H.S. MARTIN</span>
                  </div>
                  <img src={agiGroupLogo} alt="AGI Group" className="ql-agi-logo" />
                </div>
                <div className="ql-company">
                  <h1>H.S. Martin Process Systems (India) Private Limited</h1>
                  <p className="ql-formerly">
                    (Formerly Syrris Scientific Equipment Private Limited)
                  </p>
                  <p>No 1/2 Narayanaswamy Compound, FCI Road, Doorvaninagar Post,</p>
                  <p>Bangalore 560016, INDIA</p>
                  <p>Email: Sales@hsmartin-india.com</p>
                </div>
              </header>
            )}
            {/* PRODUCTS TABLE — Bulk starts this section on page 2; Standard keeps its existing flow. */}
            <section className="ql-block ql-products-page">
              <table className="ql-table">
                <thead>
                  <tr>
                    <th className="ql-col-sl">Sl No</th>
                    <th>Product Description</th>
                    <th className="ql-col-qty">Qty</th>
                    <th className="ql-col-num">Rate Net</th>
                    <th className="ql-col-num">Amount</th>
                    <th className="no-print ql-col-x"></th>
                  </tr>
                </thead>

                <tbody>
                  {items.map((item, index) => (
                    <tr key={item.id}>
                      <td className="ql-center">{index + 1}</td>

                      <td>
                        <AreaField
                          value={item.description}
                          onChange={(value) => updateItem(item.id, "description", value)}
                          placeholder="e.g. PTFE Shaft Stirrer, Screw Propeller, Exposed End, Shaft 10, L 750mm, Rotor Ø 70"
                          rows={2}
                          charsPerLine={28}
                        />
                      </td>

                      <td className="ql-center">
                        <div className="ql-qty no-print">
                          <input
                            type="number"
                            min="0"
                            className="ql-input ql-num"
                            value={item.quantity}
                            onChange={(e) => updateItem(item.id, "quantity", e.target.value)}
                          />
                          <input
                            className="ql-input ql-unit"
                            value={item.unit}
                            onChange={(e) => updateItem(item.id, "unit", e.target.value)}
                          />
                        </div>
                        <span className="print-only">
                          {item.quantity} {item.unit}
                        </span>
                      </td>

                      <td className="ql-right">
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          className="ql-input ql-num no-print"
                          value={item.rate}
                          onChange={(e) => updateItem(item.id, "rate", e.target.value)}
                        />
                        <span className="print-only">{amountText(item.rate)}</span>
                      </td>

                      <td className="ql-right">{amountText(lineAmount(item))}</td>

                      <td className="no-print ql-center">
                        <button
                          type="button"
                          className="ql-remove"
                          title="Remove row"
                          onClick={() => removeItem(item.id)}
                          disabled={items.length === 1}
                        >
                          ✕
                        </button>
                      </td>
                    </tr>
                  ))}

                  <tr className="ql-total-row">
                    <td></td>
                    <td></td>
                    <td className="ql-center">
                      <strong>Total</strong>
                    </td>
                    <td></td>
                    <td className="ql-right">
                      <strong>{amountText(subtotal)}</strong>
                    </td>
                    <td className="no-print"></td>
                  </tr>

                  {showSpecialDiscountInTable && (
                    <>
                      <tr className="ql-discount-row">
                        <td></td>
                        <td colSpan={3} className="ql-right">
                          Less Special Discount @ {discountPercent}%
                        </td>
                        <td className="ql-right">- {amountText(discountAmount)}</td>
                        <td className="no-print"></td>
                      </tr>
                      <tr className="ql-total-row ql-net-amount-row">
                        <td></td>
                        <td colSpan={3} className="ql-right">
                          <strong>Net Amount</strong>
                        </td>
                        <td className="ql-right">
                          <strong>{amountText(netAmount)}</strong>
                        </td>
                        <td className="no-print"></td>
                      </tr>
                    </>
                  )}
                  {showFreightInTable && (
                    <>
                      <tr className="ql-freight-row">
                        <td></td>
                        <td colSpan={3} className="ql-right">
                          Freight Charges
                        </td>
                        <td className="ql-right">{amountText(freightAmount)}</td>
                        <td className="no-print"></td>
                      </tr>
                      {/* With GST shown, the Grand Total row already includes freight. */}
                      {!showGstInTotals && (
                        <tr className="ql-total-row">
                          <td></td>
                          <td colSpan={3} className="ql-right">
                            <strong>Total with Freight</strong>
                          </td>
                          <td className="ql-right">
                            <strong>{amountText(taxableAmount)}</strong>
                          </td>
                          <td className="no-print"></td>
                        </tr>
                      )}
                    </>
                  )}

                  {showGstInTotals && (
                    <>
                      <tr>
                        <td></td>
                        <td colSpan={3} className="ql-right">
                          GST @ {Number(gstRate) || 0}%
                        </td>
                        <td className="ql-right">{amountText(gstAmount)}</td>
                        <td className="no-print"></td>
                      </tr>
                      <tr className="ql-total-row">
                        <td></td>
                        <td colSpan={3} className="ql-right">
                          <strong>Grand Total</strong>
                        </td>
                        <td className="ql-right">
                          <strong>{amountText(grandTotal)}</strong>
                        </td>
                        <td className="no-print"></td>
                      </tr>
                    </>
                  )}
                </tbody>
              </table>

              {/* PRICING CONTROLS (screen only) */}
              <div className="ql-controls no-print">
                <button type="button" className="quotation-secondary-button" onClick={addItem}>
                  + Add Product
                </button>

                <label>
                  Special Discount (%)
                  <input
                    type="number"
                    min="0"
                    max="100"
                    className="ql-input ql-num"
                    value={discount}
                    onChange={(e) => setDiscount(e.target.value)}
                  />
                </label>

                <label>
                  GST (%)
                  <input
                    type="number"
                    min="0"
                    className="ql-input ql-num"
                    value={gstRate}
                    onChange={(e) => setGstRate(e.target.value)}
                  />
                </label>

                <label className="ql-check">
                  <input
                    type="checkbox"
                    checked={showGstInTotals}
                    onChange={(e) => setShowGstInTotals(e.target.checked)}
                  />
                  Show GST amount in the table
                </label>

                <label className="ql-check">
                  <input
                    type="checkbox"
                    checked={showSpecialDiscountInTable}
                    onChange={(e) => setShowSpecialDiscountInTable(e.target.checked)}
                  />
                  Show special discount in the table
                </label>
                <label className="ql-check">
                  <input
                    type="checkbox"
                    checked={showFreightInTable}
                    onChange={(e) => setShowFreightInTable(e.target.checked)}
                  />
                  Show freight charges in the table
                </label>

                {showFreightInTable && (
                  <label>
                    Freight Charges (₹)
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      className="ql-input ql-num"
                      value={freight}
                      onChange={(e) => setFreight(e.target.value)}
                    />
                  </label>
                )}
              </div>
            </section>

            {/* TERMS & CONDITIONS — displayed immediately after the products table */}
            <section className="ql-block">
              <h3 className="ql-terms-title">TERMS &amp; CONDITIONS</h3>

              <div className="ql-terms">
                <span>PRICES</span>
                <span>:</span>
                <TextField value={prices} onChange={setPrices} className="ql-wide" />

                <span>DELIVERY</span>
                <span>:</span>
                <AreaField value={delivery} onChange={setDelivery} rows={2} />

                <span>TAXES</span>
                <span>:</span>
                <span>{taxes}</span>
                <div className={`ql-term-row ${freightInsurance.trim() ? "" : "ql-term-empty"}`}>
                  <span>FREIGHT &amp; INSURANCE</span>
                  <span>:</span>
                  <TextField
                    value={freightInsurance}
                    onChange={setFreightInsurance}
                    className="ql-wide"
                    placeholder="Freight & insurance terms (optional)"
                  />
                </div>

                <span>PAYMENTS</span>
                <span>:</span>
                <TextField value={payments} onChange={setPayments} className="ql-wide" />
                <div className={`ql-term-row ${warranty.trim() ? "" : "ql-term-empty"}`}>
                  <span>WARRANTY</span>
                  <span>:</span>
                  <TextField
                    value={warranty}
                    onChange={setWarranty}
                    className="ql-wide"
                    placeholder="Warranty (optional)"
                  />
                </div>
                <span>F.O.R</span>
                <span>:</span>
                <TextField value={forTerms} onChange={setForTerms} className="ql-wide" />

                <span>VALIDITY</span>
                <span>:</span>
                <TextField value={validity} onChange={setValidity} className="ql-wide" />
              </div>
            </section>

            {/* Keep the signatory at the end of the complete quotation. This places
            it on page 1 when the quotation fits on one page, and on the final
            page when the quotation continues onto a second page. */}
            <div className="ql-footer-signoff">
              <section className="ql-block ql-signoff">
                <p>Thanking You</p>
                <p className="ql-gap">Yours truly,</p>
                <p>
                  <strong>For H.S. Martin Process Systems (India) Private Limited</strong>
                </p>
                <img
                  src={hsmInsignia}
                  alt="Authorised signatory stamp"
                  style={{ display: "block", height: "85px", width: "auto", margin: "6px 0" }}
                />
                <p className="ql-signatory">Authorised Signatory</p>
              </section>

              <footer className="ql-footer">
                Registered Office: Unit 607 E Ecstasy Business Park, JSD Road, Mulund West, Mumbai
                400 080. CIN No: U29268MH2009PTC192974 | PAN : AANCS0966M | www.hs-martin.in
              </footer>
            </div>
          </div>
        </main>
      </div>
    </div>
  );
}