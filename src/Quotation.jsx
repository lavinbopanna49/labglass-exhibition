import { useEffect, useMemo, useRef, useState } from "react";
import html2pdf from "html2pdf.js";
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

export default function Quotation({ onClose }) {
  const params = new URLSearchParams(window.location.search);
  const visitorIdFromUrl = params.get("visitor_id");

  const [mode, setMode] = useState("home");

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
  const [editingQuotationId, setEditingQuotationId] = useState(null);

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

  // Opened from a visitor's Follow-ups entry (?visitor_id=...)
  useEffect(() => {
    if (!visitorIdFromUrl) return;

    async function openForVisitor() {
      const list = await loadVisitors();
      await startNewQuotation();

      const visitor = list.find((item) => item.id === visitorIdFromUrl);
      if (visitor) fillCustomerFromVisitor(visitor);
    }

    openForVisitor();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visitorIdFromUrl]);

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
    await startNewQuotation("create");
    if (!visitors.length) await loadVisitors();
  }

  async function openCreateBulkQuotation() {
    await startNewQuotation("bulk-create");
    if (!visitors.length) await loadVisitors();
  }

  /* ---------------- Saved quotations ---------------- */

  async function loadQuotations() {
    setLoadingQuotations(true);
    setQuotationError("");

    const { data, error } = await supabase
      .from("quotations")
      .select("id, quotation_number, company, customer_name, quotation_date, created_at, pdf_path, is_sent, is_ordered, quotation_data")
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
    navigateQuotationMode(shouldPrint ? "create" : destinationMode);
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

      const pdfBlob = await html2pdf()
        .set({
          margin: 0,
          filename: `${reference.replace(/[^a-zA-Z0-9-_]/g, "_")}.pdf`,
          image: { type: "jpeg", quality: 0.98 },
          html2canvas: {
            scale: 2,
            windowWidth: 1200,
            useCORS: true,
            allowTaint: false,
            imageTimeout: 20000,
            backgroundColor: "#ffffff",
          },
          jsPDF: { unit: "mm", format: "a4", orientation: "portrait" },
          pagebreak: { mode: ["avoid-all", "css", "legacy"], avoid: [".ql-footer-signoff", ".ql-footer", ".ql-signoff", "tr"] },
        })
        .from(sheet)
        .outputPdf("blob");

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

      const pdfBlob = await html2pdf()
        .set({
          margin: 0,
          filename: `${reference.replace(/[^a-zA-Z0-9-_]/g, "_")}.pdf`,
          image: { type: "jpeg", quality: 0.98 },
          html2canvas: {
            scale: 2,
            // Force desktop layout during PDF capture, even if the browser
            // window is narrow and the on-screen page is using mobile CSS.
            windowWidth: 1200,
            useCORS: true,
            allowTaint: false,
            imageTimeout: 20000,
            backgroundColor: "#ffffff",
          },
          jsPDF: { unit: "mm", format: "a4", orientation: "portrait" },
          pagebreak: {
            mode: ["avoid-all", "css", "legacy"],
            avoid: [".ql-footer-signoff", ".ql-footer", ".ql-signoff", "tr"],
          }
        })
        .from(sheet)
        .outputPdf("blob");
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

  // Bulk = saved from the bulk screen, or older quotations with more than one item.
  const isBulkQuotation = (q) =>
    Boolean(q.quotation_data?.isBulk) ||
    (Array.isArray(q.quotation_data?.items) && q.quotation_data.items.length > 1);

  const visibleQuotations =
    mode === "orders" ? quotations.filter((q) => q.is_ordered)
    : mode === "bulk" ? quotations.filter(isBulkQuotation)
    : quotations;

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

            <button type="button" className="quotation-management-card" onClick={openCreateQuotation}>
              <span className="quotation-management-icon">＋</span>
              <strong>Create Quotation</strong>
              <span>Prepare a new quotation for a customer.</span>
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
          </div>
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
                  {visibleQuotations.map((q) => (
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
        /* Make the two quotation workflows unmistakably separate pages. */
        .quotation-create-page.bulk-quotation-page { background:#eaf2fb; }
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
        .bulk-quotation-page .quotation-mode-indicator {
          border-left-color:#245b91; background:#f3f8ff; color:#173e68;
        }
        .bulk-quotation-page .quotation-mode-indicator .mode-tag { background:#245b91; }
        .bulk-quotation-page .quotation-mode-indicator small { color:#58718d; }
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
          margin: auto 0 0 !important;
          padding: 14px 0 0 !important;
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


        {/* ADDRESSEE */}
        <section className="ql-address">
          <label className="quotation-required-label no-print">CUSTOMER COMPANY <span>* REQUIRED</span></label>
          <TextField
            value={customer.company}
            onChange={(value) => updateCustomer("company", value)}
            placeholder="Customer company name (required)"
            className="ql-wide"
          />
          <AreaField
            value={customer.address}
            onChange={(value) => updateCustomer("address", value)}
            placeholder={"Address lines\ne.g. Santa Monica Works\nCorlim, North Goa,\n403110 - India"}
            rows={4}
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

        <section className="ql-block">
          <AreaField value={closing} onChange={setClosing} rows={2} />
        </section>

        {/* PRODUCTS TABLE — always starts at the top of PDF page 2 */}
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

              {showSpecialDiscountInTable && discountPercent > 0 && (
                <>
                  <tr>
                    <td></td>
                    <td colSpan={3} className="ql-right">
                      Less Special Discount @ {discountPercent}%
                    </td>
                    <td className="ql-right">- {amountText(discountAmount)}</td>
                    <td className="no-print"></td>
                  </tr>
                  <tr className="ql-total-row">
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

        {/* SIGN-OFF FIRST, REGISTERED-OFFICE FOOTER AT THE BOTTOM */}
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

      </main>
      </div>
    </div>
  );
}