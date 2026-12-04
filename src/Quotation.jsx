import { useEffect, useMemo, useState } from "react";
import { supabase } from "./supabase";
import "./Quotation.css";

const createItem = () => ({
  id: crypto.randomUUID(),
  product: "",
  description: "",
  quantity: 1,
  unit: "Nos",
  rate: 0,
});

const makeQuotationNumber = () =>
  `HSM-${new Date().getFullYear()}-${Date.now().toString().slice(-6)}`;

export default function Quotation({ onClose }) {
  const params = new URLSearchParams(window.location.search);
  const visitorId = params.get("visitor_id");

  const [mode, setMode] = useState("home");
  const [visitor, setVisitor] = useState(null);
  const [loadingVisitor, setLoadingVisitor] = useState(false);
  const [visitorError, setVisitorError] = useState("");
  const [quotations, setQuotations] = useState([]);
  const [loadingQuotations, setLoadingQuotations] = useState(false);
  const [quotationError, setQuotationError] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState("");

  const [quotationDate] = useState(new Date().toISOString().slice(0, 10));
  const [validity, setValidity] = useState("30 days");
  const [quotationNumber, setQuotationNumber] = useState(makeQuotationNumber);
  const [items, setItems] = useState([createItem()]);
  const [gstRate, setGstRate] = useState(18);
  const [discount, setDiscount] = useState(0);
  const [notes, setNotes] = useState("");
  const [terms, setTerms] = useState(
    "Prices are subject to the applicable taxes. Delivery and payment terms will be confirmed at the time of order."
  );

  useEffect(() => {
    async function loadVisitor() {
      if (!visitorId) return;

      setLoadingVisitor(true);
      setVisitorError("");

      const { data: sessionData } = await supabase.auth.getSession();

      if (!sessionData.session) {
        setVisitorError("Your login session has expired. Please log in again.");
        setLoadingVisitor(false);
        return;
      }

      const { data, error } = await supabase
        .from("visitors")
        .select("*")
        .eq("id", visitorId)
        .single();

      if (error) {
        setVisitorError(error.message);
      } else {
        setVisitor(data);
      }

      setLoadingVisitor(false);
    }

    loadVisitor();
  }, [visitorId]);

  async function loadQuotations() {
    setLoadingQuotations(true);
    setQuotationError("");

    const { data: sessionData } = await supabase.auth.getSession();

    if (!sessionData.session) {
      setQuotationError("Your login session has expired. Please log in again.");
      setLoadingQuotations(false);
      return;
    }

    const { data, error } = await supabase
      .from("quotations")
      .select("*")
      .order("created_at", { ascending: false });

    if (error) {
      setQuotationError(error.message);
      setQuotations([]);
    } else {
      setQuotations(data || []);
    }

    setLoadingQuotations(false);
  }

  function openCreateQuotation() {
    setSaveMessage("");
    setMode("create");
  }

  async function openAllQuotations() {
    setMode("all");
    await loadQuotations();
  }

  function updateItem(id, field, value) {
    setItems((current) =>
      current.map((item) =>
        item.id === id ? { ...item, [field]: value } : item
      )
    );
  }

  function addItem() {
    setItems((current) => [...current, createItem()]);
  }

  function removeItem(id) {
    setItems((current) =>
      current.length === 1
        ? current
        : current.filter((item) => item.id !== id)
    );
  }

  const subtotal = useMemo(
    () =>
      items.reduce(
        (total, item) =>
          total +
          Math.max(0, Number(item.quantity) || 0) *
            Math.max(0, Number(item.rate) || 0),
        0
      ),
    [items]
  );

  const discountAmount = subtotal * (Math.max(0, discount) / 100);
  const taxableAmount = subtotal - discountAmount;
  const gstAmount = taxableAmount * (Math.max(0, gstRate) / 100);
  const grandTotal = taxableAmount + gstAmount;

  const money = (amount) =>
    new Intl.NumberFormat("en-IN", {
      style: "currency",
      currency: "INR",
      maximumFractionDigits: 2,
    }).format(Number(amount) || 0);

  async function saveQuotation() {
    if (!visitor) {
      setSaveMessage(
        "No customer is selected. Open Create Quotation from a visitor's Follow-ups entry in the CRM."
      );
      return;
    }

    if (!items.some((item) => item.product.trim())) {
      setSaveMessage("Please enter at least one product name before saving.");
      return;
    }

    setSaving(true);
    setSaveMessage("");

    try {
      const { data: quotation, error: quotationInsertError } =
        await supabase
          .from("quotations")
          .insert({
            quotation_number: quotationNumber,
            visitor_id: visitor.id,
            customer_name: visitor.name || "",
            company: visitor.company || "",
            email: visitor.email || "",
            phone: visitor.phone || "",
            quotation_date: quotationDate,
            validity,
            subtotal,
            discount_percent: Number(discount) || 0,
            discount_amount: discountAmount,
            gst_percent: Number(gstRate) || 0,
            gst_amount: gstAmount,
            grand_total: grandTotal,
            notes,
            terms,
          })
          .select()
          .single();

      if (quotationInsertError) throw quotationInsertError;

      const itemRows = items
        .filter((item) => item.product.trim())
        .map((item) => ({
          quotation_id: quotation.id,
          product: item.product,
          description: item.description,
          quantity: Number(item.quantity) || 0,
          unit: item.unit,
          rate: Number(item.rate) || 0,
          amount:
            (Number(item.quantity) || 0) * (Number(item.rate) || 0),
        }));

      const { error: itemsInsertError } = await supabase
        .from("quotation_items")
        .insert(itemRows);

      if (itemsInsertError) {
        setSaveMessage(
          `Quotation ${quotationNumber} was saved, but its product rows could not be saved: ${itemsInsertError.message}`
        );
        setSaving(false);
        return;
      }

      setSaveMessage("Quotation saved successfully.");
      await loadQuotations();
      setMode("all");
    } catch (error) {
      setSaveMessage(error.message || "Could not save the quotation.");
    } finally {
      setSaving(false);
    }
  }

  // QUOTATION MANAGEMENT HOME
  if (mode === "home") {
    return (
      <div className="quotation-page quotation-management-home">
        <div className="quotation-toolbar no-print">
          <div>
            <strong>H.S. MARTIN</strong>
            <span>Quotation Management</span>
          </div>

          <button
            className="quotation-secondary-button"
            onClick={onClose}
          >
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
            <button
              type="button"
              className="quotation-management-card"
              onClick={openAllQuotations}
            >
              <span className="quotation-management-icon">▤</span>
              <strong>All Quotations</strong>
              <span>View quotations that have already been saved.</span>
            </button>

            <button
              type="button"
              className="quotation-management-card"
              onClick={openCreateQuotation}
            >
              <span className="quotation-management-icon">＋</span>
              <strong>Create Quotation</strong>
              <span>
                Prepare a quotation
                {visitor?.name
                  ? ` for ${visitor.name}`
                  : " for a CRM customer"}.
              </span>
            </button>
          </div>

          {visitorError && (
            <p className="quotation-management-note">{visitorError}</p>
          )}
        </main>
      </div>
    );
  }

  // ALL QUOTATIONS
  if (mode === "all") {
    return (
      <div className="quotation-page">
        <div className="quotation-toolbar no-print">
          <div>
            <strong>H.S. MARTIN</strong>
            <span>Quotation Management</span>
          </div>

          <div className="quotation-toolbar-actions">
            <button
              className="quotation-secondary-button"
              onClick={() => setMode("home")}
            >
              Back
            </button>

            <button
              className="quotation-primary-button"
              onClick={openCreateQuotation}
            >
              + Create Quotation
            </button>
          </div>
        </div>

        <main className="quotation-list-content">
          <h1>All Quotations</h1>

          <p className="quotation-list-subtitle">
            Quotations saved in the CRM.
          </p>

          {loadingQuotations ? (
            <div className="quotation-message">
              Loading quotations...
            </div>
          ) : quotationError ? (
            <div className="quotation-message">
              <p>{quotationError}</p>

              <button
                className="quotation-primary-button"
                onClick={loadQuotations}
              >
                Try again
              </button>
            </div>
          ) : quotations.length === 0 ? (
            <div className="quotation-empty-state">
              <h3>No quotations saved yet</h3>
              <p>Create your first quotation to see it listed here.</p>

              <button
                className="quotation-primary-button"
                onClick={openCreateQuotation}
              >
                Create Quotation
              </button>
            </div>
          ) : (
            <div className="quotation-list-table-wrap">
              <table className="quotation-list-table">
                <thead>
                  <tr>
                    <th>Quotation No.</th>
                    <th>Customer</th>
                    <th>Company</th>
                    <th>Date</th>
                    <th>Grand Total</th>
                  </tr>
                </thead>

                <tbody>
                  {quotations.map((quotation) => (
                    <tr key={quotation.id}>
                      <td>{quotation.quotation_number}</td>
                      <td>{quotation.customer_name || "—"}</td>
                      <td>{quotation.company || "—"}</td>
                      <td>{quotation.quotation_date || "—"}</td>
                      <td>{money(quotation.grand_total)}</td>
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

  // CREATE QUOTATION
  if (loadingVisitor) {
    return (
      <div className="quotation-message">
        Loading customer details...
      </div>
    );
  }

  if (visitorError || !visitor) {
    return (
      <div className="quotation-message">
        <h2>Unable to create quotation</h2>

        <p>
          {visitorError ||
            "No customer was selected. Please open Create Quotation from a visitor's Follow-ups entry in the CRM."}
        </p>

        <button onClick={() => setMode("home")}>
          Back to Quotation Management
        </button>
      </div>
    );
  }

  const address = [
    visitor.city,
    visitor.state || visitor.union_territory,
    visitor.country,
  ]
    .filter(Boolean)
    .join(", ");

  return (
    <div className="quotation-page">
      <div className="quotation-toolbar no-print">
        <div>
          <strong>H.S. MARTIN</strong>
          <span>Quotation Management</span>
        </div>

        <div className="quotation-toolbar-actions">
          <button
            className="quotation-secondary-button"
            onClick={() => setMode("home")}
          >
            Back
          </button>

          <button
            className="quotation-secondary-button"
            onClick={onClose}
          >
            Close
          </button>

          <button
            className="quotation-primary-button"
            onClick={() => window.print()}
          >
            Generate / Save PDF
          </button>

          <button
            className="quotation-primary-button"
            onClick={saveQuotation}
            disabled={saving}
          >
            {saving ? "Saving..." : "Save Quotation"}
          </button>
        </div>
      </div>

      {saveMessage && (
        <div className="quotation-save-message no-print">
          {saveMessage}
        </div>
      )}

      <main className="quotation-sheet">
        <header className="quotation-header">
          <div>
            <h1>H.S. MARTIN</h1>
            <p>Laboratory Glassware &amp; Process Equipment</p>
          </div>

          <div className="quotation-heading">
            <h2>QUOTATION</h2>
            <p>{quotationNumber}</p>
          </div>
        </header>

        <hr />

        <section className="quotation-meta">
          <div>
            <label>Quotation Number</label>
            <strong>{quotationNumber}</strong>
          </div>

          <div>
            <label>Quotation Date</label>
            <strong>{quotationDate}</strong>
          </div>

          <div>
            <label>Validity</label>
            <input
              className="printable-input"
              value={validity}
              onChange={(e) => setValidity(e.target.value)}
            />
          </div>
        </section>

        <section className="quotation-customer">
          <h3>Customer Details</h3>

          <div className="quotation-customer-grid">
            <div>
              <label>Customer Name</label>
              <strong>{visitor.name || "—"}</strong>
            </div>

            <div>
              <label>Company</label>
              <strong>{visitor.company || "—"}</strong>
            </div>

            <div>
              <label>Designation</label>
              <strong>{visitor.designation || "—"}</strong>
            </div>

            <div>
              <label>Email</label>
              <strong>{visitor.email || "—"}</strong>
            </div>

            <div>
              <label>Phone</label>
              <strong>{visitor.phone || "—"}</strong>
            </div>

            <div>
              <label>Address</label>
              <strong>{address || "—"}</strong>
            </div>
          </div>
        </section>

        <section className="quotation-products">
          <div className="quotation-section-heading">
            <h3>Products &amp; Pricing</h3>

            <button
              className="no-print add-item-button"
              onClick={addItem}
            >
              + Add Product
            </button>
          </div>

          <div className="quotation-table-wrapper">
            <table className="quotation-table">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Product</th>
                  <th>Description</th>
                  <th>Qty</th>
                  <th>Unit</th>
                  <th>Rate (₹)</th>
                  <th>Amount (₹)</th>
                  <th className="no-print">Remove</th>
                </tr>
              </thead>

              <tbody>
                {items.map((item, index) => (
                  <tr key={item.id}>
                    <td>{index + 1}</td>

                    <td>
                      <input
                        value={item.product}
                        placeholder="Product name"
                        onChange={(e) =>
                          updateItem(
                            item.id,
                            "product",
                            e.target.value
                          )
                        }
                      />
                    </td>

                    <td>
                      <input
                        value={item.description}
                        placeholder="Description"
                        onChange={(e) =>
                          updateItem(
                            item.id,
                            "description",
                            e.target.value
                          )
                        }
                      />
                    </td>

                    <td>
                      <input
                        type="number"
                        min="0"
                        value={item.quantity}
                        onChange={(e) =>
                          updateItem(
                            item.id,
                            "quantity",
                            e.target.value
                          )
                        }
                      />
                    </td>

                    <td>
                      <input
                        value={item.unit}
                        onChange={(e) =>
                          updateItem(
                            item.id,
                            "unit",
                            e.target.value
                          )
                        }
                      />
                    </td>

                    <td>
                      <input
                        type="number"
                        min="0"
                        value={item.rate}
                        onChange={(e) =>
                          updateItem(
                            item.id,
                            "rate",
                            e.target.value
                          )
                        }
                      />
                    </td>

                    <td className="amount-cell">
                      {money(
                        (Number(item.quantity) || 0) *
                          (Number(item.rate) || 0)
                      )}
                    </td>

                    <td className="no-print">
                      <button
                        className="remove-item-button"
                        onClick={() => removeItem(item.id)}
                      >
                        Remove
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="quotation-bottom">
          <div className="quotation-notes">
            <h3>Notes</h3>

            <textarea
              className="printable-input"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Enter additional notes..."
              rows={4}
            />

            <h3>Terms &amp; Conditions</h3>

            <textarea
              className="printable-input"
              value={terms}
              onChange={(e) => setTerms(e.target.value)}
              rows={4}
            />
          </div>

          <div className="quotation-totals">
            <div>
              <span>Subtotal</span>
              <strong>{money(subtotal)}</strong>
            </div>

            <div>
              <span>Discount (%)</span>
              <input
                type="number"
                min="0"
                max="100"
                value={discount}
                onChange={(e) =>
                  setDiscount(Number(e.target.value))
                }
              />
            </div>

            <div>
              <span>Discount Amount</span>
              <strong>{money(discountAmount)}</strong>
            </div>

            <div>
              <span>Taxable Amount</span>
              <strong>{money(taxableAmount)}</strong>
            </div>

            <div>
              <span>GST (%)</span>
              <input
                type="number"
                min="0"
                value={gstRate}
                onChange={(e) =>
                  setGstRate(Number(e.target.value))
                }
              />
            </div>

            <div>
              <span>GST Amount</span>
              <strong>{money(gstAmount)}</strong>
            </div>

            <div className="quotation-grand-total">
              <span>Grand Total</span>
              <strong>{money(grandTotal)}</strong>
            </div>
          </div>
        </section>

        <footer className="quotation-footer">
          <div>
            <strong>Thank you for your enquiry.</strong>
            <p>We look forward to doing business with you.</p>
          </div>

          <div className="quotation-signature">
            <p>For H.S. MARTIN</p>
            <strong>Authorised Signatory</strong>
          </div>
        </footer>
      </main>
    </div>
  );
}