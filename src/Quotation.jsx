import { useEffect, useMemo, useRef, useState } from "react";
import html2canvas from "html2canvas";
import { jsPDF } from "jspdf";
import { supabase } from "./supabase";
import agiGroupLogo from "./assets/agi-group-logo.jpg";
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
    [visitor.state || visitor.union_territory, visitor.country]
      .filter(Boolean)
      .join(", "),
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
          new Error(`The ${img.alt || "quotation"} image could not be loaded. Check its file path.`)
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
            : reject(new Error(`The ${img.alt || "quotation"} image loaded without valid image data.`));
        };

        const handleError = () => {
          cleanup();
          reject(new Error(`The ${img.alt || "quotation"} image could not be loaded. Check its file path.`));
        };

        img.addEventListener("load", handleLoad, { once: true });
        img.addEventListener("error", handleError, { once: true });
      });
    })
  );
}

// Builds the PDF page by page from an off-screen copy of the quotation, so
// EVERY A4 page carries the company letterhead at the top and the signatory +
// registered-office footer at the bottom.
//
//   Bulk:     page 1 is the covering letter. The product table starts on its
//             own page and continues onto further pages if it is long.
//   Standard: one flowing letter. Page 1 holds the letter and as many product
//             rows as fit; any further page repeats the letterhead and signatory.
//
// Product rows are never cut in half. The totals rows stay with the table, and
// the terms move to a new page if they do not fit under it.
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

    const host = isBulk ? sheet.cloneNode(false) : stage;
    if (isBulk) stage.appendChild(host);
    const pages = [];

    let flat;
    let makeShell;
    if (isBulk) {
      const letterEl = sheet.querySelector(".quotation-letter-content");
      const detailsEl = sheet.querySelector(".quotation-details-content");
      if (!letterEl || !detailsEl) throw new Error("Could not find the bulk quotation pages.");

      // Page 1: the covering letter (already has its own letterhead and signatory).
      const letterPage = letterEl.cloneNode(true);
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
    const letterheadEl = preBlocks.find((n) => n.classList.contains("ql-letterhead")) || preBlocks[0];
    const contTop = letterheadEl ? [letterheadEl] : [];

    const tableEl = productsEl.querySelector("table");
    const theadEl = tableEl.tHead;
    const bodyRows = Array.from(tableEl.tBodies[0].rows);
    const itemRows = bodyRows.slice(0, itemCount);
    const summaryRows = bodyRows.slice(itemCount);

    const overflows = (page) => page.el.getBoundingClientRect().height > pageHeightPx + 2;

    // Every page = top blocks + table (optional) + signatory/footer.
    const addPage = async (topNodes, { withTable = true } = {}) => {
      const el = makeShell();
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
      el.appendChild(signoff);
      host.appendChild(el);
      await waitForQuotationImages(el);

      const page = { el, section, tbody, signoff };
      pages.push(el);
      return page;
    };

    // Standard keeps the whole letter on page 1; Bulk starts the table on a fresh page.
    const canDropTable = preBlocks.length > contTop.length;
    let current = await addPage(preBlocks);
    current.first = true;

    for (const row of itemRows) {
      const rowClone = row.cloneNode(true);
      current.tbody.appendChild(rowClone);
      if (!overflows(current)) continue;

      current.tbody.removeChild(rowClone);

      if (current.tbody.children.length === 0) {
        if (current.first && canDropTable) {
          // Not even one row fits under the letter: the table starts on page 2.
          current.el.removeChild(current.section);
          current.tbody = null;
        } else {
          // A single row taller than a whole page: keep it (sliced below).
          current.tbody.appendChild(rowClone);
          continue;
        }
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

    // Terms & conditions go under the table; if they do not fit they get their own page.
    if (afterBlocks.length) {
      const nodes = afterBlocks.map((n) => n.cloneNode(true));
      nodes.forEach((n) => last.el.insertBefore(n, last.signoff));
      if (overflows(last)) {
        nodes.forEach((n) => last.el.removeChild(n));
        const extra = await addPage(contTop, { withTable: false });
        afterBlocks.forEach((n) => extra.el.insertBefore(n.cloneNode(true), extra.signoff));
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

      // Safety net: if a page is still taller than A4, slice it instead of losing content.
      const pxPerPage = Math.floor((canvas.width * PAGE_H) / PAGE_W);
      const slices = Math.max(1, Math.ceil((canvas.height - 4) / pxPerPage));

      for (let s = 0; s < slices; s++) {
        const sliceH = Math.min(pxPerPage, canvas.height - s * pxPerPage);
        const slice = document.createElement("canvas");
        slice.width = canvas.width;
        slice.height = sliceH;
        const ctx = slice.getContext("2d");
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, slice.width, slice.height);
        ctx.drawImage(canvas, 0, s * pxPerPage, canvas.width, sliceH, 0, 0, canvas.width, sliceH);

        if (!firstPage) pdf.addPage();
        firstPage = false;
        pdf.addImage(slice.toDataURL("image/jpeg", 0.98), "JPEG", 0, 0, PAGE_W, (sliceH * PAGE_W) / canvas.width);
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
  salutation: "Dear Madam,",
  subject: "Quotation for the supply of [Product / Equipment Name]",
  intro:
    "We have pleasure in enclosing herewith our rates wherein we have quoted our competitive rates for the best Quality items taking into consideration the use for which you require these units.\n\nWe hope you will find our rates quote competitive and in line with your requirements and you will place your valuable order with us in the due course.\n\nShould you require any further clarification, please do not hesitate to write to us. We shall send you all particulars immediately on receipt of your letter.",
  closing:
    "Awaiting for your valued orders and assuring you of our best services always.",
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
      <span className={`print-only ${className}`}>{value}</span>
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

  useEffect(() => {
    if (!navigationSeededRef.current) {
      window.history.pushState(
        {
          ...(window.history.state || {}),
          quotationScreen: true,
          quotationMode: "home",
        },
        "",
        window.location.href
      );
      navigationSeededRef.current = true;
    }

    const handlePopState = (event) => {
      if (event.state?.quotationScreen) {
        setMode(event.state.quotationMode || "home");
      } else {
        onCloseRef.current?.();
      }
    };

    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, []);

  function navigateQuotationMode(nextMode) {
    window.history.pushState(
      {
        ...(window.history.state || {}),
        quotationScreen: true,
        quotationMode: nextMode,
      },
      "",
      window.location.href
    );
    setMode(nextMode);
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
  const [quotationDate, setQuotationDate] = useState(
    new Date().toISOString().slice(0, 10)
  );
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

  // Terms & conditions
  const [prices, setPrices] = useState(DEFAULTS.prices);
  const [delivery, setDelivery] = useState(DEFAULTS.delivery);
  const [payments, setPayments] = useState(DEFAULTS.payments);
  const [forTerms, setForTerms] = useState(DEFAULTS.forTerms);
  const [validity, setValidity] = useState(DEFAULTS.validity);

  const taxes = `GST @ ${Number(gstRate) || 0}% Extra`;
  const quotationDraftKey = "hs-martin-quotation-draft-v1";
  const [draftSavedAt, setDraftSavedAt] = useState("");

  // Autosave the working quotation locally as the user types. This protects
  // the draft when switching apps with Alt+Tab, refreshing, or returning later.
  useEffect(() => {
    if (mode !== "create" && mode !== "bulk-create") return;
    const draft = {
      mode, fy, sequence, reference, referenceEdited, quotationDate, customer,
      selectedVisitorId, salutation, subject, intro, closing, items, discount,
      gstRate, showGstInTotals, showSpecialDiscountInTable, prices, delivery,
      payments, forTerms, validity, editingQuotationId, savedAt: new Date().toISOString(),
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
  }, [mode, fy, sequence, reference, referenceEdited, quotationDate, customer,
      selectedVisitorId, salutation, subject, intro, closing, items, discount,
      gstRate, showGstInTotals, showSpecialDiscountInTable, prices, delivery,
      payments, forTerms, validity, editingQuotationId]);

  function restoreQuotationDraft(draft) {
    if (!draft) return false;
    setFy(draft.fy || financialYear());
    setSequence(draft.sequence || 1);
    setReference(draft.reference || "");
    setReferenceEdited(Boolean(draft.referenceEdited));
    setQuotationDate(draft.quotationDate || new Date().toISOString().slice(0, 10));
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
    if (!printAfterLoad || mode !== "create") return;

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

    const visitor = visitors.find((item) => item.id === id);
    if (visitor) fillCustomerFromVisitor(visitor);
  }

  function updateCustomer(field, value) {
    setCustomer((current) => ({ ...current, [field]: value }));
  }

  // Load the Orders Placed screen when opened directly from the homepage.
  useEffect(() => {
    if (initialMode === "orders") loadQuotations();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialMode]);

  // Opened from a visitor's Follow-ups entry (?visitor_id=...)
  useEffect(() => {
    if (isEmployee || !visitorIdFromUrl) return;

    async function openForVisitor() {
      const list = await loadVisitors();
      await startNewQuotation();

      const visitor = list.find((item) => item.id === visitorIdFromUrl);
      if (visitor) fillCustomerFromVisitor(visitor);
    }

    openForVisitor();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visitorIdFromUrl, isEmployee]);

  /* ---------------- New quotation ---------------- */

  async function nextSequence() {
    const { count, error } = await supabase
      .from("quotations")
      .select("id", { count: "exact", head: true });

    return error ? 1 : (count || 0) + 1;
  }

  async function startNewQuotation(nextMode = "create") {
    setFy(financialYear());
    setReferenceEdited(false);
    setQuotationDate(new Date().toISOString().slice(0, 10));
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
    setSaveMessage("");
    setEditingQuotationId(null);
    navigateQuotationMode(nextMode);

    setSequence(await nextSequence());
  }

  async function openCreateQuotation() {
    const draft = getSavedQuotationDraft();
    if (draft && window.confirm("A saved quotation draft was found. Would you like to resume it?")) {
      restoreQuotationDraft(draft);
      navigateQuotationMode(draft.mode === "bulk-create" ? "bulk-create" : "create");
    } else {
      await startNewQuotation("create");
    }
    if (!visitors.length) await loadVisitors();
  }

  async function openCreateBulkQuotation() {
    const draft = getSavedQuotationDraft();
    if (draft && window.confirm("A saved quotation draft was found. Would you like to resume it?")) {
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
      .select("id, quotation_number, iso_number, company, customer_name, quotation_date, created_at, pdf_path, is_sent, is_ordered, quotation_data")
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
    setAllocationLoading(true);
    const { data, error } = await supabase
      .from("quotations")
      .select("id, quotation_number, iso_number, company, customer_name, quotation_date, created_at, quotation_data")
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

  async function saveAllocationItemField(quotation, itemId, itemIndex, field, value) {
    const allowedFields = ["unitAllocation", "dueDate", "extraSpecifications", "readyForDispatch", "productionStatus", "dispatchedAt", "dispatchDetails"];
    if (!allowedFields.includes(field)) return;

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
      const { error } = await supabase.from("employee_jobs")
        .update({ [column]: value === undefined ? null : value })
        .eq("id", quotation.id);
      setAllocationSavingId("");
      if (error) {
        alert("Could not save manufacturing update: " + error.message);
        return false;
      }
      setAllocationQuotations((current) => current.map((q) => q.id === quotation.id ? {
        ...q,
        quotation_data: { ...q.quotation_data, items: (q.quotation_data?.items || []).map((item) => ({
          ...item,
          ...(item.id === quotation.id ? { [field]: value } : {})
        })) }
      } : q));
      return true;
    }

    // Read the latest in-memory quotation so edits to different fields do not
    // overwrite one another when autosaves happen close together.
    const latestQuotation =
      allocationQuotations.find((q) => q.id === quotation.id) || quotation;
    const currentData = latestQuotation.quotation_data || {};
    const currentItems = Array.isArray(currentData.items) ? currentData.items : [];
    const updatedItems = currentItems.map((item, index) =>
      (itemId ? item.id === itemId : index === itemIndex)
        ? { ...item, [field]: value === undefined ? null : value }
        : item
    );
    const updatedQuotationData = { ...currentData, items: updatedItems };
    const savingKey = `${quotation.id}:${itemId || `legacy-${itemIndex}`}`;
    setAllocationSavingId(savingKey);

    // Optimistically update the page so the latest value is available to the
    // next field save immediately.
    setAllocationQuotations((current) =>
      current.map((q) => q.id === quotation.id
        ? { ...q, quotation_data: updatedQuotationData }
        : q)
    );

    const { error } = await supabase
      .from("quotations")
      .update({ quotation_data: updatedQuotationData })
      .eq("id", quotation.id);

    setAllocationSavingId("");
    if (error) {
      alert("Could not save item details: " + error.message);
      const { data } = await supabase
        .from("quotations")
        .select("id, quotation_number, iso_number, company, customer_name, quotation_date, created_at, quotation_data")
        .eq("id", quotation.id)
        .single();
      if (data) {
        setAllocationQuotations((current) =>
          current.map((q) => q.id === quotation.id ? data : q)
        );
      }
      return false;
    }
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
        const result = await supabase.from("employee_jobs")
          .select("id,iso_number,product,quantity,unit,unit_allocation,due_date,extra_specifications,production_status,ready_for_dispatch,dispatched_at,dispatch_details,created_at,updated_at")
          .order("created_at", { ascending: false });
        error = result.error;
        data = (result.data || []).map((row) => ({
          id: row.id,
          iso_number: row.iso_number,
          quotation_data: { items: [{
            id: row.id, description: row.product, quantity: row.quantity, unit: row.unit,
            unitAllocation: row.unit_allocation, dueDate: row.due_date,
            extraSpecifications: row.extra_specifications,
            productionStatus: row.production_status,
            readyForDispatch: row.ready_for_dispatch,
            dispatchedAt: row.dispatched_at,
            dispatchDetails: row.dispatch_details || {},
          }] }
        }));
      } else {
        const result = await supabase.from("quotations")
          .select("id, quotation_number, iso_number, company, customer_name, quotation_date, created_at, quotation_data")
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
        () => refreshProductionData(false)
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
        alert("Could not generate the ISO number. The item has not been assigned. " + (error?.message || "Please try again."));
        return;
      }

      isoNumber = data;
      setAllocationQuotations((current) => current.map((q) =>
        q.id === quotation.id ? { ...q, iso_number: isoNumber } : q
      ));
    }

    return saveAllocationItemField(
      { ...quotation, iso_number: isoNumber },
      itemId,
      itemIndex,
      "unitAllocation",
      allocation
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
    setQuotations((current) => current.map((q) =>
      q.id === quotationId ? { ...q, is_ordered: isOrdered } : q
    ));
  }

  async function editQuotation(q, shouldPrint = false, destinationMode = "create") {
    if (!q.quotation_data) {
      setQuotationError("This quotation was created before editable quotation data was enabled. It cannot be edited; create a new quotation instead.");
      return;
    }
    const data = q.quotation_data;
    setEditingQuotationId(shouldPrint ? null : q.id);
    setPrintAfterLoad(shouldPrint);
    setFy(data.fy || financialYear());
    setSequence(data.sequence || 1);
    setReference(q.quotation_number || "");
    setReferenceEdited(true);
    setQuotationDate(q.quotation_date || data.quotationDate || new Date().toISOString().slice(0, 10));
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
    setSaveMessage(
      shouldPrint
        ? `Ready to print ${q.quotation_number}.`
        : `Editing ${q.quotation_number}. Save to replace its PDF with the revised quotation.`
    );
    navigateQuotationMode(shouldPrint ? (isBulkQuotation(q) ? "bulk-create" : "create") : destinationMode);
  }

  /* ---------------- Product rows ---------------- */

  function updateItem(id, field, value) {
    setItems((current) =>
      current.map((item) => (item.id === id ? { ...item, [field]: value } : item))
    );
  }

  function addItem() {
    setItems((current) => [...current, createItem()]);
  }

  function removeItem(id) {
    setItems((current) =>
      current.length === 1 ? current : current.filter((item) => item.id !== id)
    );
  }

  const lineAmount = (item) =>
    Math.max(0, Number(item.quantity) || 0) * Math.max(0, Number(item.rate) || 0);

  /* ---------------- Totals ---------------- */

  const subtotal = useMemo(
    () => items.reduce((total, item) => total + lineAmount(item), 0),
    [items]
  );

  const discountPercent = Math.min(100, Math.max(0, Number(discount) || 0));
  const discountAmount = subtotal * (discountPercent / 100);
  const netAmount = subtotal - discountAmount;
  const gstAmount = netAmount * (Math.max(0, Number(gstRate) || 0) / 100);
  const grandTotal = netAmount + gstAmount;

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
        fy, sequence, quotationDate, customer, selectedVisitorId,
        salutation, subject, intro, closing, items, discount, gstRate,
        showGstInTotals, showSpecialDiscountInTable, prices, delivery, payments, forTerms, validity,
      };
      const record = {
        quotation_number: reference,
        company: customer.company.trim(),
        customer_name: customer.attention.trim(),
        quotation_date: quotationDate,
        pdf_path: uploadedPath,
        quotation_data: quotationData,
      };

      setSaveMessage(editingQuotationId ? "Updating revised quotation..." : "Saving quotation record...");
      let databaseError;
      let oldPdfPath = null;
      if (editingQuotationId) {
        const existing = quotations.find((q) => q.id === editingQuotationId);
        oldPdfPath = existing?.pdf_path || null;
        const { error } = await supabase.from("quotations").update(record).eq("id", editingQuotationId);
        databaseError = error;
      } else {
        const { error } = await supabase.from("quotations").insert({ ...record, is_sent: false, is_ordered: false });
        databaseError = error;
      }
      if (databaseError) throw databaseError;

      if (oldPdfPath && oldPdfPath !== uploadedPath) {
        await supabase.storage.from("quotation-pdfs").remove([oldPdfPath]);
      }
      setSaveMessage(editingQuotationId
        ? `Quotation ${reference} revised successfully.`
        : `Quotation ${reference} created and PDF saved successfully.`);
      setEditingQuotationId(null);
      try { window.localStorage.removeItem(quotationDraftKey); } catch {}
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
    const { data, error } = await supabase.storage
      .from("quotation-pdfs")
      .createSignedUrl(pdfPath, 60 * 5);
    if (error) {
      setQuotationError(error.message);
      return;
    }
    window.open(data.signedUrl, "_blank", "noopener,noreferrer");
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
      `Permanently delete ${label}${company}?\n\nThis will remove the quotation and its order/production tracking data. This action cannot be undone.`
    );
    if (!confirmed) return;

    setDeletingQuotationId(quotation.id);
    setQuotationError("");

    const { error } = await supabase
      .from("quotations")
      .delete()
      .eq("id", quotation.id);

    if (error) {
      setQuotationError(`Could not delete ${label}: ${error.message}`);
      setDeletingQuotationId(null);
      return;
    }

    // Remove the linked PDF from storage when one exists. The quotation row
    // is already deleted, so a storage cleanup failure should not restore it.
    if (quotation.pdf_path) {
      const { error: storageError } = await supabase
        .storage
        .from("quotation-pdfs")
        .remove([quotation.pdf_path]);
      if (storageError) {
        console.warn("Quotation deleted, but its stored PDF could not be removed:", storageError.message);
      }
    }

    setQuotations((current) => current.filter((q) => q.id !== quotation.id));
    setDeletingQuotationId(null);
  }

  // Bulk = saved from the bulk screen, or older quotations with more than one item.
  const isBulkQuotation = (q) =>
    Boolean(q.quotation_data?.isBulk) ||
    (Array.isArray(q.quotation_data?.items) && q.quotation_data.items.length > 1);

  const visibleQuotations =
    mode === "orders" ? quotations.filter((q) => q.is_ordered)
    : mode === "bulk" ? quotations.filter(isBulkQuotation)
    : quotations;

  const sortedVisibleQuotations = [...visibleQuotations].sort((a, b) => {
    if (quotationSort === "date-asc" || quotationSort === "date-desc") {
      const aDate = a.quotation_date || a.created_at || "";
      const bDate = b.quotation_date || b.created_at || "";
      return quotationSort === "date-asc"
        ? aDate.localeCompare(bDate)
        : bDate.localeCompare(aDate);
    }
    if (quotationSort === "company") {
      return (a.company || "").localeCompare(b.company || "");
    }
    if (quotationSort === "number") {
      return (a.quotation_number || "").localeCompare(b.quotation_number || "", undefined, { numeric: true });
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

            <button type="button" className="quotation-management-card" onClick={openBulkQuotations}>
              <span className="quotation-management-icon">▤</span>
              <strong>Bulk Quotations</strong>
              <span>View quotations containing multiple items or long product lists.</span>
            </button>

            <button type="button" className="quotation-management-card" onClick={openOrders}>
              <span className="quotation-management-icon">✓</span>
              <strong>Orders Placed</strong>
              <span>View quotations that customers have confirmed as orders.</span>
            </button>

            <button type="button" className="quotation-management-card" onClick={openUnitAllocation}>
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
    return <div className="quotation-page"><div className="quotation-message">You do not have access to this workspace.</div><button type="button" onClick={onClose}>Back to Home</button></div>;
  }

  if (mode === "production") {
    const productionRows = allocationQuotations.flatMap((quotation) => {
      const items = Array.isArray(quotation.quotation_data?.items)
        ? quotation.quotation_data.items
        : [];

      return items
        .map((item, index) => ({ ...item, sourceIndex: index }))
        .filter((item) => String(item.unitAllocation || "").trim().toLowerCase() === "manufacturing" && item.readyForDispatch !== true)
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
      return !term ||
        String(item.description || "").toLowerCase().includes(term) ||
        String(item.isoNumber || "").toLowerCase().includes(term);
    });

    return (
      <div className="quotation-page production-queue-page">
        <div className="quotation-toolbar no-print production-toolbar">
          <div>
            <strong>H.S. MARTIN</strong>
            <span>Production Queue</span>
          </div>
          <div className="quotation-toolbar-actions">
            <button type="button" className="quotation-secondary-button" onClick={() => window.history.back()}>
              Back
            </button>
            <button type="button" className="quotation-secondary-button" onClick={onClose}>
              Main Home
            </button>
          </div>
        </div>

        <main className="quotation-list-content production-content">
          <div className="production-heading" style={{ display: "flex", justifyContent: "space-between", alignItems: "end", gap: 16, flexWrap: "wrap" }}>
            <div>
              <h1 style={{ marginBottom: 6 }}>Production Queue</h1>
              
            </div>
            <div style={{ background: "#eaf3f9", border: "1px solid #c8deed", borderRadius: 10, padding: "12px 18px", minWidth: 130 }}>
              <div style={{ fontSize: 12, color: "#52687d" }}>Items in production</div>
              <strong style={{ fontSize: 25, color: "#174b68" }}>{filteredProductionRows.length}</strong>
            </div>
          </div>

          <input
            type="search"
            value={allocationSearch}
            onChange={(event) => setAllocationSearch(event.target.value)}
            placeholder="Search ISO number or product..."
            style={{ width: "100%", maxWidth: 480, boxSizing: "border-box", margin: "18px 0", padding: "11px 13px", border: "1px solid #cbd5e1", borderRadius: 8 }}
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
                    const saving = allocationSavingId === `${item.quotationId}:${item.id || "legacy"}`;
                    return (
                      <tr key={item.productionKey}>
                        <td><strong>{item.isoNumber}</strong></td>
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
                              if (quotation) saveAllocationItemField(quotation, item.id, item.sourceIndex, "productionStatus", nextStatus);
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
                            title={status !== "Packing" ? "Move the item to Packing first" : "Move item to Dispatch"}
                            onClick={() => {
                              if (quotation && window.confirm("Move this item to Dispatch? It will be removed from Production Queue.")) {
                                saveAllocationItemField(quotation, item.id, item.sourceIndex, "readyForDispatch", true);
                              }
                            }}
                          >Ready for Dispatch</button>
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
    const allDispatchRows = allocationQuotations.flatMap((quotation) => {
      const items = Array.isArray(quotation.quotation_data?.items)
        ? quotation.quotation_data.items
        : [];
      return items
        .map((item, index) => ({ ...item, sourceIndex: index }))
        .filter((item) => item.readyForDispatch === true)
        .map((item) => ({
          ...item,
          dispatchKey: `${quotation.id}:${item.id || item.sourceIndex}`,
          quotationId: quotation.id,
          isoNumber: quotation.iso_number || "Not assigned",
        }));
    });
    const dispatchRows = allDispatchRows.filter((item) => !item.dispatchedAt);
    const dispatchedRows = allDispatchRows
      .filter((item) => Boolean(item.dispatchedAt))
      .sort((a, b) => String(b.dispatchedAt).localeCompare(String(a.dispatchedAt)));
    const filterRows = (rows) => rows.filter((item) => {
      const term = allocationSearch.trim().toLowerCase();
      return !term ||
        String(item.description || "").toLowerCase().includes(term) ||
        String(item.isoNumber || "").toLowerCase().includes(term);
    });
    const filteredDispatchRows = filterRows(dispatchRows);
    const filteredDispatchedRows = filterRows(dispatchedRows);
    const todayLocal = () => {
      const now = new Date();
      const local = new Date(now.getTime() - now.getTimezoneOffset() * 60000);
      return local.toISOString().slice(0, 10);
    };
    const updateDispatchDraft = (item, field, value) => {
      setDispatchDrafts((current) => ({
        ...current,
        [item.dispatchKey]: {
          ...(current[item.dispatchKey] || item.dispatchDetails || {}),
          [field]: value,
        },
      }));
    };

    const saveDispatchDetails = async (item) => {
      const quotation = allocationQuotations.find((q) => q.id === item.quotationId);
      if (!quotation) return;
      const details = dispatchDrafts[item.dispatchKey] || item.dispatchDetails || {};
      const saved = await saveAllocationItemField(quotation, item.id, item.sourceIndex, "dispatchDetails", details);
      if (saved) setExpandedDispatchKey("");
    };

    const markAsDispatched = (item) => {
      const quotation = allocationQuotations.find((q) => q.id === item.quotationId);
      const details = dispatchDrafts[item.dispatchKey] || item.dispatchDetails || {};
      if (!details.dispatchDate) {
        alert("Please enter the dispatch date in Dispatch Details before marking this item as dispatched.");
        setExpandedDispatchKey(item.dispatchKey);
        return;
      }
      if (quotation && window.confirm(`Mark ${item.isoNumber} — ${item.description || "item"} as dispatched?`)) {
        saveAllocationItemField(quotation, item.id, item.sourceIndex, "dispatchedAt", details.dispatchDate);
      }
    };

    return (
      <div className="quotation-page production-queue-page dispatch-queue-page">
        <div className="quotation-toolbar no-print production-toolbar">
          <div><strong>H.S. MARTIN</strong><span>Dispatch</span></div>
          <div className="quotation-toolbar-actions">
            <button type="button" className="quotation-secondary-button" onClick={() => window.history.back()}>Back</button>
            <button type="button" className="quotation-secondary-button" onClick={onClose}>Main Home</button>
          </div>
        </div>
        <main className="quotation-list-content production-content">
          <div className="production-heading" style={{ display: "flex", justifyContent: "space-between", alignItems: "end", gap: 16, flexWrap: "wrap" }}>
            <div><h1 style={{ marginBottom: 6 }}>Dispatch</h1><p style={{ margin: 0, color: "#64748b" }}>Track items awaiting dispatch and maintain a dated dispatch history.</p></div>
            <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
              <button type="button" onClick={() => setDispatchView("ready")} aria-pressed={dispatchView === "ready"} style={{ textAlign: "left", cursor: "pointer", background: dispatchView === "ready" ? "linear-gradient(135deg,#dbeafe,#eff6ff)" : "#f8fafc", border: dispatchView === "ready" ? "2px solid #3b82f6" : "1px solid #cbd5e1", borderRadius: 12, padding: "12px 18px", minWidth: 145 }}>
                <div style={{ fontSize: 12, color: "#1d4ed8", fontWeight: 700 }}>READY FOR DISPATCH</div>
                <strong style={{ fontSize: 26, color: "#1e40af" }}>{dispatchRows.length}</strong>
              </button>
              <button type="button" onClick={() => setDispatchView("dispatched")} aria-pressed={dispatchView === "dispatched"} style={{ textAlign: "left", cursor: "pointer", background: dispatchView === "dispatched" ? "linear-gradient(135deg,#dcfce7,#f0fdf4)" : "#f8fafc", border: dispatchView === "dispatched" ? "2px solid #16a34a" : "1px solid #cbd5e1", borderRadius: 12, padding: "12px 18px", minWidth: 145 }}>
                <div style={{ fontSize: 12, color: "#15803d", fontWeight: 700 }}>DISPATCHED</div>
                <strong style={{ fontSize: 26, color: "#166534" }}>{dispatchedRows.length}</strong>
              </button>
            </div>
          </div>
          <input type="search" value={allocationSearch} onChange={(event) => setAllocationSearch(event.target.value)} placeholder="Search ISO number or product..." style={{ width: "100%", maxWidth: 480, boxSizing: "border-box", margin: "18px 0", padding: "11px 13px", border: "1px solid #cbd5e1", borderRadius: 8 }} />
          {dispatchView === "ready" && <section style={{ marginBottom: 32 }}>
            <h2 style={{ margin: "8px 0 14px", fontSize: 20, color: "#1d4ed8" }}>Ready for Dispatch</h2>
            {allocationLoading ? <div className="quotation-message">Loading dispatch items...</div> : filteredDispatchRows.length === 0 ? (
              <div className="quotation-empty-state"><h3>No items ready for dispatch</h3><p>Mark an item as Ready for Dispatch in the Production Queue to make it appear here.</p></div>
            ) : (
              <div className="quotation-list-table-wrap"><table className="quotation-list-table">
                <thead><tr><th>ISO Job No.</th><th>Product / Item</th><th>Quantity</th><th>Unit</th><th>Due Date</th><th>Extra Specifications</th><th>Dispatch Details</th><th>Action</th></tr></thead>
                <tbody>{filteredDispatchRows.map((item) => {
                  const draft = dispatchDrafts[item.dispatchKey] || item.dispatchDetails || {};
                  const expanded = expandedDispatchKey === item.dispatchKey;
                  const saving = allocationSavingId === String(item.quotationId);
                  return <>
                    <tr key={item.dispatchKey}>
                      <td><strong>{item.isoNumber}</strong></td><td>{item.description || "—"}</td><td>{item.quantity ?? "—"}</td><td>{item.unit || "—"}</td><td>{item.dueDate || "—"}</td><td>{item.extraSpecifications || "—"}</td>
                      <td><button type="button" className="dispatch-return-button" onClick={() => setExpandedDispatchKey(expanded ? "" : item.dispatchKey)}>{expanded ? "Close Details" : (item.dispatchDetails && Object.values(item.dispatchDetails).some(Boolean) ? "Edit Details" : "Enter Details")}</button></td>
                      <td><button type="button" className="dispatch-return-button" disabled={saving} onClick={() => markAsDispatched(item)}>Mark Dispatched</button></td>
                    </tr>
                    {expanded && <tr key={`${item.dispatchKey}-details`}><td colSpan={8}>
                      <div style={{ background: "#f8fafc", border: "1px solid #dbe3ec", borderRadius: 10, padding: 16, display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(190px,1fr))", gap: 12 }}>
                        <label style={{ display: "grid", gap: 5, fontSize: 13 }}>Dispatch Date<input type="date" value={draft.dispatchDate || ""} onChange={(e) => updateDispatchDraft(item, "dispatchDate", e.target.value)} /></label>
                        <label style={{ display: "grid", gap: 5, fontSize: 13 }}>Transporter / Courier<input value={draft.transporter || ""} onChange={(e) => updateDispatchDraft(item, "transporter", e.target.value)} placeholder="Transporter name" /></label>
                        <label style={{ display: "grid", gap: 5, fontSize: 13 }}>Vehicle Number<input value={draft.vehicleNumber || ""} onChange={(e) => updateDispatchDraft(item, "vehicleNumber", e.target.value)} placeholder="e.g. KA 03 AB 1234" /></label>
                        <label style={{ display: "grid", gap: 5, fontSize: 13 }}>LR / Docket Number<input value={draft.lrNumber || ""} onChange={(e) => updateDispatchDraft(item, "lrNumber", e.target.value)} placeholder="LR or docket number" /></label>
                        <label style={{ display: "grid", gap: 5, fontSize: 13 }}>Number of Packages<input type="number" min="0" value={draft.packages || ""} onChange={(e) => updateDispatchDraft(item, "packages", e.target.value)} placeholder="Packages" /></label>
                        <label style={{ display: "grid", gap: 5, fontSize: 13 }}>Remarks<input value={draft.remarks || ""} onChange={(e) => updateDispatchDraft(item, "remarks", e.target.value)} placeholder="Optional remarks" /></label>
                        <div style={{ gridColumn: "1 / -1", display: "flex", justifyContent: "flex-end", gap: 8 }}><button type="button" className="dispatch-return-button" disabled={saving} onClick={() => saveDispatchDetails(item)}>Save Dispatch Details</button></div>
                      </div>
                    </td></tr>}
                  </>;
                })}</tbody>
              </table></div>
            )}
          </section>}
          {dispatchView === "dispatched" && <section>
            <h2 style={{ margin: "8px 0 14px", fontSize: 20, color: "#15803d" }}>Dispatched</h2>
            {filteredDispatchedRows.length === 0 ? (
              <div className="quotation-empty-state"><h3>No dispatched items yet</h3><p>Items marked as dispatched will appear here with their dispatch date.</p></div>
            ) : (
              <div className="quotation-list-table-wrap"><table className="quotation-list-table">
                <thead><tr><th>ISO Job No.</th><th>Product / Item</th><th>Quantity</th><th>Unit</th><th>Due Date</th><th>Dispatch Date</th><th>Dispatch Details</th></tr></thead>
                <tbody>{filteredDispatchedRows.map((item) => {
                  const draft = dispatchDrafts[item.dispatchKey] || item.dispatchDetails || {};
                  const expanded = expandedDispatchKey === item.dispatchKey;
                  const quotation = allocationQuotations.find((q) => q.id === item.quotationId);
                  const saving = allocationSavingId === String(item.quotationId);
                  return <>
                    <tr key={item.dispatchKey} style={{ background: "#f0fdf4" }}>
                      <td><strong style={{ color: "#166534" }}>{item.isoNumber}</strong></td><td>{item.description || "—"}</td><td>{item.quantity ?? "—"}</td><td>{item.unit || "—"}</td><td>{item.dueDate || "—"}</td><td><span style={{ display: "inline-block", background: "#dcfce7", color: "#166534", borderRadius: 999, padding: "4px 9px", fontWeight: 700 }}>{item.dispatchedAt || "—"}</span></td>
                      <td><button type="button" className="dispatch-return-button" onClick={() => setExpandedDispatchKey(expanded ? "" : item.dispatchKey)}>{expanded ? "Close Details" : "View / Edit Details"}</button></td>
                    </tr>
                    {expanded && <tr key={`${item.dispatchKey}-details`}><td colSpan={7}>
                      <div style={{ background: "#f8fafc", border: "1px solid #dbe3ec", borderRadius: 10, padding: 16, display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(190px,1fr))", gap: 12 }}>
                        <label style={{ display: "grid", gap: 5, fontSize: 13 }}>Dispatch Date<input type="date" value={draft.dispatchDate || item.dispatchedAt || ""} onChange={(e) => updateDispatchDraft(item, "dispatchDate", e.target.value)} /></label>
                        <label style={{ display: "grid", gap: 5, fontSize: 13 }}>Transporter / Courier<input value={draft.transporter || ""} onChange={(e) => updateDispatchDraft(item, "transporter", e.target.value)} placeholder="Transporter name" /></label>
                        <label style={{ display: "grid", gap: 5, fontSize: 13 }}>Vehicle Number<input value={draft.vehicleNumber || ""} onChange={(e) => updateDispatchDraft(item, "vehicleNumber", e.target.value)} placeholder="e.g. KA 03 AB 1234" /></label>
                        <label style={{ display: "grid", gap: 5, fontSize: 13 }}>LR / Docket Number<input value={draft.lrNumber || ""} onChange={(e) => updateDispatchDraft(item, "lrNumber", e.target.value)} placeholder="LR or docket number" /></label>
                        <label style={{ display: "grid", gap: 5, fontSize: 13 }}>Number of Packages<input type="number" min="0" value={draft.packages || ""} onChange={(e) => updateDispatchDraft(item, "packages", e.target.value)} placeholder="Packages" /></label>
                        <label style={{ display: "grid", gap: 5, fontSize: 13 }}>Remarks<input value={draft.remarks || ""} onChange={(e) => updateDispatchDraft(item, "remarks", e.target.value)} placeholder="Optional remarks" /></label>
                        <div style={{ gridColumn: "1 / -1", display: "flex", justifyContent: "flex-end", gap: 8 }}><button type="button" className="dispatch-return-button" disabled={saving || !quotation} onClick={() => saveDispatchDetails(item)}>Save Dispatch Details</button></div>
                      </div>
                    </td></tr>}
                  </>;
                })}</tbody>
              </table></div>
            )}
          </section>}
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
        .filter((item) => String(item.unitAllocation || "").trim().toLowerCase() === "trading" && item.readyForDispatch !== true)
        .map((item) => ({
          ...item,
          tradingKey: `${quotation.id}:${item.id || item.sourceIndex}`,
          quotationId: quotation.id,
          isoNumber: quotation.iso_number || "Not assigned",
        }));
    });

    const filteredTradingRows = tradingRows.filter((item) => {
      const term = allocationSearch.trim().toLowerCase();
      return !term ||
        String(item.description || "").toLowerCase().includes(term) ||
        String(item.isoNumber || "").toLowerCase().includes(term);
    });

    return (
      <div className="quotation-page production-queue-page trading-queue-page">
        <div className="quotation-toolbar no-print production-toolbar">
          <div>
            <strong>H.S. MARTIN</strong>
            <span>Trading Queue</span>
          </div>
          <div className="quotation-toolbar-actions">
            <button type="button" className="quotation-secondary-button" onClick={() => window.history.back()}>
              Back
            </button>
            <button type="button" className="quotation-secondary-button" onClick={onClose}>
              Main Home
            </button>
          </div>
        </div>

        <main className="quotation-list-content production-content">
          <div className="production-heading" style={{ display: "flex", justifyContent: "space-between", alignItems: "end", gap: 16, flexWrap: "wrap" }}>
            <div>
              <h1 style={{ marginBottom: 6 }}>Trading Queue</h1>
              
            </div>
            <div style={{ background: "#fffbeb", border: "1px solid #fde68a", borderRadius: 10, padding: "12px 18px", minWidth: 130 }}>
              <div style={{ fontSize: 12, color: "#854d0e" }}>Items in trading</div>
              <strong style={{ fontSize: 25, color: "#a16207" }}>   {filteredTradingRows.length}  </strong>
            </div>
          </div>

          <input
            type="search"
            value={allocationSearch}
            onChange={(event) => setAllocationSearch(event.target.value)}
            placeholder="Search ISO number or product..."
            style={{ width: "100%", maxWidth: 480, boxSizing: "border-box", margin: "18px 0", padding: "11px 13px", border: "1px solid #cbd5e1", borderRadius: 8 }}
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
                      <td><strong>{item.isoNumber}</strong></td>
                      <td>{item.description || "—"}</td>
                      <td>{item.quantity ?? "—"}</td>
                      <td>{item.unit || "—"}</td>
                      <td>{item.dueDate || "—"}</td>
                      <td>{item.extraSpecifications || "—"}</td>
                      <td><button type="button" className="production-ready-button" disabled={allocationSavingId === `${item.quotationId}:${item.id || "legacy"}`} onClick={() => { const quotation = allocationQuotations.find((q) => q.id === item.quotationId); if (quotation && window.confirm("Move this trading item to Dispatch?")) saveAllocationItemField(quotation, item.id, item.sourceIndex, "readyForDispatch", true); }}>Ready for Dispatch</button></td>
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
        String(quotation.quotation_number || "").toLowerCase().includes(searchTerm) ||
        String(quotation.company || "").toLowerCase().includes(searchTerm) ||
        String(quotation.customer_name || "").toLowerCase().includes(searchTerm);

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
            <button type="button" className="quotation-secondary-button" onClick={() => window.history.back()}>
              Back
            </button>
            <button type="button" className="quotation-secondary-button" onClick={() => navigateQuotationMode("home")}>
              Quotation Home
            </button>
            <button type="button" className="quotation-secondary-button" onClick={openUnitAllocation}>
              Refresh
            </button>
          </div>
        </div>

        <main className="quotation-list-content">
          <h1>Unit Allocation</h1>
          <p className="quotation-list-subtitle">
            Assign each quotation line item to Manufacturing or Trading. Changes save automatically.
          </p>

          <div style={{ display: "flex", gap: 10, flexWrap: "wrap", margin: "18px 0" }}>
            <input
              type="search"
              value={allocationSearch}
              onChange={(event) => setAllocationSearch(event.target.value)}
              placeholder="Search quotation number or company..."
              style={{ flex: "1 1 260px", minWidth: 220, padding: "11px 13px", border: "1px solid #cbd5e1", borderRadius: 8 }}
            />
            <select
              value={allocationFilter}
              onChange={(event) => setAllocationFilter(event.target.value)}
              style={{ minWidth: 180, padding: "11px 13px", border: "1px solid #cbd5e1", borderRadius: 8, background: "#fff" }}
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
                  ["Manufacturing", "Trading"].includes(item.unitAllocation)
                ).length;

                return (
                  <article key={quotation.id} style={{ border: "1px solid #dbe4ec", borderRadius: 12, overflow: "hidden", background: "#fff" }}>
                    <div style={{ padding: "15px 18px", background: "#eaf3f9", display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
                      <div>
                        <strong style={{ color: "#174b68" }}>{quotation.iso_number || "ISO number generated on first assignment"}</strong>
                        <div style={{ marginTop: 4, color: "#475569" }}>{quotation.quotation_number || "Quotation"} · {quotation.company || quotation.customer_name || "No company"}</div>
                      </div>
                      <span style={{ fontSize: 13, color: "#475569", fontWeight: 600 }}>
                        {assignedCount} / {items.length} items assigned
                      </span>
                    </div>

                    {items.length === 0 ? (
                      <p style={{ padding: 18, margin: 0, color: "#64748b" }}>This quotation has no saved item details.</p>
                    ) : (
                      <div style={{ overflowX: "auto" }}>
                        <table style={{ width: "100%", minWidth: 1050, borderCollapse: "collapse" }}>
                          <thead>
                            <tr style={{ background: "#f8fafc", textAlign: "left" }}>
                              <th style={{ padding: "11px 14px", minWidth: 180 }}>Item</th>
                              <th style={{ padding: "11px 14px", width: 100 }}>Quantity</th>
                              <th style={{ padding: "11px 14px", width: 200 }}>Allocation</th>
                              <th style={{ padding: "11px 14px", width: 155 }}>Due Date</th>
                              <th style={{ padding: "11px 14px", minWidth: 240 }}>Extra Specifications</th>
                            </tr>
                          </thead>
                          <tbody>
                            {items.map((item, index) => {
                              const itemKey = item.id || `legacy-${index}`;
                              const savingKey = `${quotation.id}:${item.id || `legacy-${index}`}`;
                              return (
                                <tr key={itemKey} style={{ borderTop: "1px solid #e2e8f0" }}>
                                  <td style={{ padding: "12px 14px", fontWeight: 600 }}>{item.description || `Item ${index + 1}`}</td>
                                  <td style={{ padding: "12px 14px" }}>{item.quantity ?? "—"}</td>
                                  <td style={{ padding: "9px 14px" }}>
                                    <select
                                      value={item.unitAllocation || ""}
                                      disabled={allocationSavingId === savingKey}
                                      onChange={(event) => saveItemAllocation(quotation, item.id, index, event.target.value)}
                                      style={{ width: "100%", padding: "9px 10px", border: "1px solid #cbd5e1", borderRadius: 7, background: "#fff", color: "#1e293b" }}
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
                                      onChange={(event) => saveAllocationItemField(quotation, item.id, index, "dueDate", event.target.value)}
                                      style={{ width: "100%", minWidth: 135, padding: "9px 8px", border: "1px solid #cbd5e1", borderRadius: 7, color: "#1e293b", background: "#fff" }}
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
                                            const qItems = Array.isArray(qData.items) ? qData.items : [];
                                            return {
                                              ...q,
                                              quotation_data: {
                                                ...qData,
                                                items: qItems.map((existingItem, itemIndex) =>
                                                  (item.id ? existingItem.id === item.id : itemIndex === index)
                                                    ? { ...existingItem, extraSpecifications: nextValue }
                                                    : existingItem
                                                ),
                                              },
                                            };
                                          })
                                        );
                                      }}
                                      onBlur={(event) => saveAllocationItemField(quotation, item.id, index, "extraSpecifications", event.target.value.trim())}
                                      placeholder="Add specifications..."
                                      rows={2}
                                      style={{ width: "100%", minWidth: 220, resize: "vertical", padding: "8px 10px", border: "1px solid #cbd5e1", borderRadius: 7, color: "#1e293b", font: "inherit", fontSize: 13 }}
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
            <button type="button" className="quotation-secondary-button" onClick={() => window.history.back()}>
              Back
            </button>
            <button type="button" className="quotation-secondary-button" onClick={openAllQuotations}>
              All Quotations
            </button>
            <button type="button" className="quotation-secondary-button" onClick={openBulkQuotations}>
              Bulk Quotations
            </button>
            <button type="button" className="quotation-secondary-button" onClick={openOrders}>
              Orders ({quotations.filter((q) => q.is_ordered).length})
            </button>
            {mode === "bulk" ? (
              <button type="button" className="quotation-primary-button" onClick={openCreateBulkQuotation}>
                + Create Bulk Quotation
              </button>
            ) : (
              <button type="button" className="quotation-primary-button" onClick={openCreateQuotation}>
                + Create Quotation
              </button>
            )}
          </div>
        </div>

        <main className="quotation-list-content">
          <h1>{mode === "orders" ? "Orders Placed" : mode === "bulk" ? "Bulk Quotations" : "All Quotations"}</h1>
          <p className="quotation-list-subtitle">{mode === "orders" ? "Quotations marked as ordered by the customer." : mode === "bulk" ? "Quotations containing multiple items or long product lists." : "Quotations saved in the CRM."}</p>

          <div className="quotation-list-controls no-print">
            <label htmlFor="quotation-sort">Sort quotations</label>
            <select id="quotation-sort" value={quotationSort} onChange={(e) => setQuotationSort(e.target.value)}>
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
              <h3>{mode === "orders" ? "No orders marked yet" : mode === "bulk" ? "No bulk quotations yet" : "No quotations saved yet"}</h3>
              <p>{mode === "orders" ? "Tick Ordered beside a quotation when the customer places an order." : mode === "bulk" ? "Quotations created from the bulk screen appear here." : "Create your first quotation to see it listed here."}</p>
              <button type="button" className="quotation-primary-button" onClick={mode === "bulk" ? openCreateBulkQuotation : openCreateQuotation}>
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
                          onClick={() => editQuotation(q, true)}
                        >
                          Print
                        </button>
                      </td>
                      <td className="quotation-actions-cell">
                        <button type="button" className="quotation-link-button" onClick={() => editQuotation(q, false, isBulkQuotation(q) ? "bulk-create" : "create")}>
                          Edit
                        </button>
                        {!q.is_sent && (
                          <button type="button" className="quotation-link-button" onClick={() => markQuotationSent(q.id)}>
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
    <div className={`quotation-page ql-page quotation-create-page ${mode === "bulk-create" ? "bulk-quotation-page" : ""}`}>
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
          padding:15mm 16mm 13mm;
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
          margin: 12px 0 0 !important;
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
          <span>{mode === "bulk-create" ? (editingQuotationId ? "Edit Bulk Quotation" : "Create Bulk Quotation") : (editingQuotationId ? "Edit Quotation" : "Create Quotation")}</span>
        </div>

        <div className="quotation-toolbar-actions">
          <button type="button" className="quotation-secondary-button" onClick={() => mode === "bulk-create" ? openBulkQuotations() : window.history.back()}>
            {mode === "bulk-create" ? "Back to Bulk Quotations" : "Back"}
          </button>
          <button type="button" className="quotation-secondary-button" onClick={onClose}>
            Close
          </button>
          <button
            type="button"
            className="quotation-secondary-button"
            onClick={previewQuotation}
            disabled={saving || previewing}
          >
            {previewing ? "Preparing Preview..." : "Print Preview"}
          </button>
          <button
            type="button"
            className="quotation-primary-button"
            onClick={saveQuotation}
            disabled={saving || previewing}
          >
            {saving ? "Saving..." : editingQuotationId ? "Save Revised Quotation" : "Create & Save Quotation"}
          </button>
        </div>
      </div>

      <div className={`quotation-mode-indicator no-print ${mode === "bulk-create" ? "is-bulk" : "is-standard"}`}>
        <span className="mode-tag">{mode === "bulk-create" ? "Bulk workflow" : "Standard workflow"}</span>
        <div>
          <strong>{mode === "bulk-create" ? "Bulk Quotation Page" : "Standard Quotation Page"}</strong>
          <small>{mode === "bulk-create" ? "For quotations with multiple product line items or long product lists." : "For creating a regular customer quotation with a straightforward item list."}</small>
        </div>
      </div>

      {saveMessage && <div className="quotation-save-message no-print">{saveMessage}</div>}
      {(mode === "create" || mode === "bulk-create") && (
        <div className="no-print" style={{ maxWidth: 1180, margin: "0 auto 10px", padding: "0 12px", color: "#39734a", fontSize: 12 }}>
          {draftSavedAt ? `Draft autosaved on this device at ${new Date(draftSavedAt).toLocaleTimeString()}` : "Autosaving draft…"}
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
            {loadingVisitors ? "Loading customers..." : "— New customer (type details in the letter) —"}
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
      <img
        src="/hsm-watermark.png"
        alt="H.S. Martin"
        className="ql-logo"
      />
      <span className="ql-logo-text">H.S. MARTIN</span>
    </div>

    <img
      src={agiGroupLogo}
      alt="AGI Group"
      className="ql-agi-logo"
    />
  </div>

  <div className="ql-company">
    <h1>
      H.S. Martin Process Systems (India) Private Limited
    </h1>
    <p className="ql-formerly">
      (Formerly Syrris Scientific Equipment Private Limited)
    </p>
    <p>
      No 1/2 Narayanaswamy Compound, FCI Road, Doorvaninagar Post,
    </p>
    <p>
      Bangalore 560016, INDIA
    </p>
    <p>
      Email: Sales@hsmartin-india.com
    </p>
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
    <span className="print-only">
      {printDate(quotationDate)}
    </span>
  </div>
</section>


        {/* ADDRESSEE: company name and address in one editable field.
            The first line remains the company name in the database; all
            following lines remain the postal address. */}
        <section className="ql-address">
          <label className="quotation-required-label no-print">CUSTOMER NAME &amp; ADDRESS <span>* REQUIRED</span></label>
          <AreaField
            value={[customer.company, customer.address].filter(Boolean).join("\n")}
            onChange={(value) => {
              const lines = value.split("\n");
              updateCustomer("company", lines.shift() || "");
              updateCustomer("address", lines.join("\n"));
            }}
            placeholder={"Customer company name (required)\nStreet / building\nArea, city, state\nPIN code - Country"}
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
            <span className="print-only">, {customer.designation}</span>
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
              <p><strong>For H.S Martin Process Systems (India) Private Limited</strong></p>
              <p className="ql-signatory">Authorised Signatory</p>
            </section>
            <footer className="ql-footer">
              Registered Office: Unit 607 E Ecstasy Business Park, JSD Road, Mulund West,
              Mumbai 400 080. CIN No: U29268MH2009PTC192974 | PAN : AANCS0966M |
              www.hs-martin.in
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
              <p className="ql-formerly">(Formerly Syrris Scientific Equipment Private Limited)</p>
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
                    <td className="ql-right">
                      - {amountText(discountAmount)}
                    </td>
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

            <span>PAYMENTS</span>
            <span>:</span>
            <TextField value={payments} onChange={setPayments} className="ql-wide" />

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
              <strong>For H.S Martin Process Systems (India) Private Limited</strong>
            </p>
            <p className="ql-signatory">Authorised Signatory</p>
          </section>

          <footer className="ql-footer">
            Registered Office: Unit 607 E Ecstasy Business Park, JSD Road, Mulund West,
            Mumbai 400 080. CIN No: U29268MH2009PTC192974 | PAN : AANCS0966M |
            www.hs-martin.in
          </footer>
        </div>

        </div>

      </main>
      </div>
    </div>
 );
}