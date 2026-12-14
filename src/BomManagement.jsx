import { useCallback, useEffect, useMemo, useState } from "react";
import { supabase } from "./supabase";
import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";
import "./BomManagement.css";

const blankRow = (orderItemId = "") => ({
  id: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
  order_item_id: orderItemId,
  item_name: "",
  quantity: "",
  unit: "Nos",
  notes: "",
});

function getOrderedItems(order) {
  const data = readQuotationData(order?.quotation_data);
  return Array.isArray(data.items) ? data.items.map((item, index) => ({
    id: String(item.id || `order-item-${index}`),
    description: String(item.description || item.product_name || `Item ${index + 1}`),
    quantity: item.quantity ?? "—",
    unit: item.unit || "",
    allocation: item.unitAllocation || "",
    specifications: item.extraSpecifications || "",
    deadline: item.dueDate || item.due_date || "",
  })) : [];
}

function readQuotationData(value) {
  if (!value) return {};
  if (typeof value === "string") {
    try { return JSON.parse(value); } catch { return {}; }
  }
  return typeof value === "object" && !Array.isArray(value) ? value : {};
}

function safeFilePart(value) {
  return String(value || "Order").trim().replace(/[^a-z0-9-_]+/gi, "_").replace(/^_+|_+$/g, "") || "Order";
}

export default function BomManagement({ onBack, orderContext = null }) {
  const [orders, setOrders] = useState([]);
  const [selectedOrderId, setSelectedOrderId] = useState(orderContext?.quotationId || "");
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [dirty, setDirty] = useState(false);

  const loadOrders = useCallback(async () => {
    setLoading(true);
    setError("");
    const { data, error: loadError } = await supabase
      .from("quotations")
      .select("id, quotation_number, quotation_date, created_at, is_ordered, quotation_data")
      .eq("is_ordered", true)
      .order("created_at", { ascending: false });
    if (loadError) {
      setError(loadError.message);
      setOrders([]);
    } else {
      setOrders(data || []);
    }
    setLoading(false);
  }, []);

  useEffect(() => { loadOrders(); }, [loadOrders]);

  const selectedOrder = useMemo(
    () => orders.find((order) => order.id === selectedOrderId) || null,
    [orders, selectedOrderId],
  );

  function openOrder(order) {
    if (dirty && !window.confirm("You have unsaved BOM changes. Discard them and open another order?")) return;
    const data = readQuotationData(order.quotation_data);
    const savedRows = Array.isArray(data.bom_items) ? data.bom_items : [];
    setSelectedOrderId(order.id);
    const orderedItems = getOrderedItems(order);
    setRows(savedRows.map((row, index) => ({
      id: row.id || `saved-${index}`,
      order_item_id: String(row.order_item_id || orderedItems[0]?.id || ""),
      item_name: row.item_name || row.component_name || "",
      quantity: row.quantity ?? row.required_quantity ?? "",
      unit: row.unit || "Nos",
      notes: row.notes || "",
    })));
    setDirty(false);
    setError("");
    setNotice("");
  }

  function closeOrder() {
    if (dirty && !window.confirm("You have unsaved BOM changes. Close without saving?")) return;
    setSelectedOrderId("");
    setRows([]);
    setDirty(false);
    setError("");
    setNotice("");
  }

  function updateRow(rowId, field, value) {
    setRows((current) => current.map((row) => row.id === rowId ? { ...row, [field]: value } : row));
    setDirty(true);
    setNotice("");
  }

  function addRow() {
    const orderedItems = getOrderedItems(selectedOrder);
    setRows((current) => [...current, blankRow(orderedItems[0]?.id || "")]);
    setDirty(true);
    setNotice("");
  }

  function removeRow(rowId) {
    setRows((current) => current.filter((row) => row.id !== rowId));
    setDirty(true);
    setNotice("");
  }

  async function saveBom() {
    if (!selectedOrder) return;
    const cleanedRows = rows.map((row) => ({
      id: row.id,
      order_item_id: String(row.order_item_id || ""),
      item_name: String(row.item_name || "").trim(),
      quantity: Number(row.quantity),
      unit: String(row.unit || "").trim(),
      notes: String(row.notes || "").trim(),
    }));
    const orderedItems = getOrderedItems(selectedOrder);
    if (!orderedItems.length) {
      setError("This order has no products or items in its quotation details. Add the order items first.");
      return;
    }
    if (cleanedRows.some((row) => !row.order_item_id || !row.item_name || !Number.isFinite(row.quantity) || row.quantity <= 0 || !row.unit)) {
      setError("Select an ordered product, then enter a component name, quantity greater than zero and unit for every row.");
      return;
    }

    setSaving(true);
    setError("");
    setNotice("");
    const currentData = readQuotationData(selectedOrder.quotation_data);
    const nextData = { ...currentData, bom_items: cleanedRows };
    const { error: saveError } = await supabase
      .from("quotations")
      .update({ quotation_data: nextData })
      .eq("id", selectedOrder.id);
    setSaving(false);
    if (saveError) {
      setError(saveError.message);
      return;
    }
    setOrders((current) => current.map((order) => order.id === selectedOrder.id ? { ...order, quotation_data: nextData } : order));
    setRows(cleanedRows.map((row) => ({ ...row, quantity: String(row.quantity) })));
    setDirty(false);
    setNotice("BOM saved for this order.");
  }

  async function exportOrderPdf(order = selectedOrder) {
    if (!order) return;
    // Resolve the products/items belonging to this order inside the export scope.
    // This is used by the deadline header and the ordered-items table below.
    const orderedItems = getOrderedItems(order);
    const data = readQuotationData(order.quotation_data);
    const exportRows = order.id === selectedOrderId && dirty
      ? rows
      : (Array.isArray(data.bom_items) ? data.bom_items : []).map((row, index) => ({
        id: row.id || index,
        order_item_id: String(row.order_item_id || getOrderedItems(order)[0]?.id || ""),
        item_name: row.item_name || row.component_name || "",
        quantity: row.quantity ?? row.required_quantity ?? "",
        unit: row.unit || "Nos",
        notes: row.notes || "",
      }));

    if (order.id === selectedOrderId && dirty) {
      setError("Save your BOM before exporting the PDF.");
      return;
    }
    if (!exportRows.length) {
      setError("Add and save at least one BOM item before exporting.");
      return;
    }

    setExporting(true);
    setError("");
    setNotice("");
    try {
      const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
      const orderNumber = order.quotation_number || order.id;
      const safeOrder = safeFilePart(orderNumber);
      const deadlines = [...new Set(orderedItems.map((item) => item.deadline).filter(Boolean))];
      const deadlineText = deadlines.length ? deadlines.join(", ") : "—";

      doc.setFont("helvetica", "bold");
      doc.setFontSize(17);
      doc.setTextColor(35, 77, 53);
      doc.text("H.S. MARTIN", 14, 18);
      doc.setFontSize(14);
      doc.text("BILL OF MATERIALS", 14, 28);
      doc.setFont("helvetica", "normal");
      doc.setFontSize(10);
      doc.setTextColor(55, 65, 60);
      doc.text(`Order No.: ${orderNumber}`, 14, 41);
      doc.text(`Order Date: ${order.quotation_date || "—"}`, 14, 48);
      doc.text(`Deadline: ${deadlineText}`, 14, 55);

      let tableStartY = 64;
      doc.setFont("helvetica", "bold");
      doc.setFontSize(11);
      doc.setTextColor(35, 77, 53);
      doc.text("PRODUCTS / ITEMS IN THIS ORDER", 14, tableStartY);
      autoTable(doc, {
        startY: tableStartY + 5,
        head: [["S.No.", "Ordered Product / Item", "Order Qty", "Unit", "Deadline"]],
        body: orderedItems.map((item, index) => [index + 1, item.description, item.quantity, item.unit || "—", item.deadline || "—"]),
        theme: "grid",
        headStyles: { fillColor: [232, 242, 235], textColor: [35, 77, 53], fontStyle: "bold" },
        styles: { font: "helvetica", fontSize: 8, cellPadding: 2.5, textColor: [45, 55, 50], overflow: "linebreak" },
        columnStyles: { 0: { cellWidth: 13 }, 1: { cellWidth: 76 }, 2: { cellWidth: 25 }, 3: { cellWidth: 20 }, 4: { cellWidth: "auto" } },
      });
      tableStartY = (doc.lastAutoTable?.finalY || 90) + 12;
      if (tableStartY > 255) {
        doc.addPage();
        tableStartY = 20;
      }
      doc.setFont("helvetica", "bold");
      doc.setFontSize(11);
      doc.setTextColor(35, 77, 53);
      doc.text("BILL OF MATERIALS / COMPONENTS", 14, tableStartY);
      const itemNameById = new Map(orderedItems.map((item) => [item.id, item.description]));
      autoTable(doc, {
        startY: tableStartY + 5,
        head: [["S.No.", "For Ordered Product / Item", "Component / Material", "Required Qty", "Unit", "Remarks"]],
        body: exportRows.map((row, index) => [index + 1, itemNameById.get(String(row.order_item_id)) || "General", row.item_name || "—", row.quantity ?? "—", row.unit || "—", row.notes || ""]),
        theme: "grid",
        headStyles: { fillColor: [232, 242, 235], textColor: [35, 77, 53], fontStyle: "bold" },
        styles: { font: "helvetica", fontSize: 9, cellPadding: 3, textColor: [45, 55, 50], overflow: "linebreak" },
        columnStyles: { 0: { cellWidth: 12 }, 1: { cellWidth: 42 }, 2: { cellWidth: 48 }, 3: { cellWidth: 23 }, 4: { cellWidth: 17 }, 5: { cellWidth: "auto" } },
        didDrawPage: () => {
          doc.setFontSize(8);
          doc.setTextColor(120);
          doc.text(`H.S. Martin | ${orderNumber} | Page ${doc.internal.getCurrentPageInfo().pageNumber}`, 196, 288, { align: "right" });
        },
      });
      doc.save(`HSM_BOM_${safeOrder}.pdf`);
      setNotice(`PDF exported for order ${orderNumber}.`);
    } catch (exportError) {
      setError(`Could not create the PDF: ${exportError.message}`);
    } finally {
      setExporting(false);
    }
  }

  return (
    <div className="quotation-page bom-page">
      <div className="quotation-toolbar no-print">
        <div><strong>H.S. MARTIN</strong><span>Bill of Materials</span></div>
        <div className="quotation-toolbar-actions">
          <button type="button" className="quotation-secondary-button" onClick={onBack}>Back to Orders</button>
          <button type="button" className="quotation-secondary-button" onClick={loadOrders}>Refresh Orders</button>
        </div>
      </div>

      <main className="quotation-list-content bom-content">
        <div className="bom-heading">
          <div>
            <p>MANUFACTURING</p>
            <h1>Bill of Materials</h1>
            <span>Every product and item in each order is listed automatically. Add the components required for each ordered item, then export that order's BOM as a PDF.</span>
          </div>
        </div>

        {error && <div className="bom-alert error" role="alert">{error}</div>}
        {notice && <div className="bom-alert success" role="status">{notice}</div>}

        {loading ? <div className="quotation-message">Loading orders...</div> : (
          <>
            <section className="bom-panel">
              <div className="bom-panel-heading">
                <div><h2>Orders</h2><p>Every order marked as ordered appears here automatically.</p></div>
                <span>{orders.length} orders</span>
              </div>
              {orders.length ? (
                <div className="bom-table-wrap">
                  <table className="bom-table">
                    <thead><tr><th>Order No.</th><th>Order Date</th><th>Deadline</th><th>Ordered Products</th><th>BOM Components</th><th>Action</th></tr></thead>
                    <tbody>
                      {orders.map((order) => {
                        const count = Array.isArray(readQuotationData(order.quotation_data).bom_items)
                          ? readQuotationData(order.quotation_data).bom_items.length : 0;
                        const orderedCount = getOrderedItems(order).length;
                        return (
                          <tr key={order.id} className={selectedOrderId === order.id ? "bom-selected-order" : ""}>
                            <td><strong>{order.quotation_number || "—"}</strong></td>
                            <td>{order.quotation_date || "—"}</td>
                            <td>{[...new Set(getOrderedItems(order).map((item) => item.deadline).filter(Boolean))].join(", ") || "—"}</td>
                            <td>{orderedCount}</td>
                            <td>{count}</td>
                            <td>
                              <div className="bom-row-actions">
                                {selectedOrderId === order.id ? (
                                  <button type="button" className="bom-export-link" onClick={closeOrder}>Close BOM</button>
                                ) : (
                                  <button type="button" className="bom-export-link" onClick={() => openOrder(order)}>Open BOM</button>
                                )}
                                {count > 0 && <button type="button" className="bom-export-link" disabled={exporting} onClick={() => exportOrderPdf(order)}>{exporting ? "Preparing..." : "Export PDF"}</button>}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              ) : <div className="bom-empty">No orders found. Mark a quotation as ordered to see it here.</div>}
            </section>

            {selectedOrder && (
              <section className="bom-panel bom-editor-panel">
                <div className="bom-panel-heading">
                  <div>
                    <h2>BOM – Order {selectedOrder.quotation_number || "—"}</h2>
                  </div>
                  <div className="bom-editor-heading-actions">
                    <span>{rows.length} rows{dirty ? " · Unsaved changes" : " · Saved"}</span>
                    <button type="button" className="bom-export-link" onClick={closeOrder}>Close BOM</button>
                  </div>
                </div>
                <div className="bom-order-summary">
                  <div><small>ORDER NUMBER</small><strong>{selectedOrder.quotation_number || "—"}</strong></div>
                  <div><small>DEADLINE</small><strong>{[...new Set(getOrderedItems(selectedOrder).map((item) => item.deadline).filter(Boolean))].join(", ") || "—"}</strong></div>
                </div>

                <section className="bom-ordered-items">
                  <div className="bom-ordered-items-heading">
                    <h3>Products / Items in this Order</h3>
                    <span>{getOrderedItems(selectedOrder).length} items</span>
                  </div>
                  {getOrderedItems(selectedOrder).length ? (
                    <div className="bom-ordered-item-list">
                      {getOrderedItems(selectedOrder).map((item, index) => (
                        <div className="bom-ordered-item" key={item.id}>
                          <strong>{index + 1}. {item.description}</strong>
                          <span>Order quantity: {item.quantity} {item.unit}</span>
                          <span>Deadline: {item.deadline || "—"}</span>
                          {item.allocation && <span>Type: {item.allocation}</span>}
                          {item.specifications && <p>{item.specifications}</p>}
                        </div>
                      ))}
                    </div>
                  ) : <div className="bom-empty">No products or items were found in this order's quotation details.</div>}
                </section>

                <div className="bom-components-heading">
                  <h3>Components / Materials for Ordered Items</h3>
                  <p>Add the components required for each product above.</p>
                </div>
                <div className="bom-table-wrap">
                  <table className="bom-table bom-edit-table">
                    <thead><tr><th style={{ width: "55px" }}>S.No.</th><th>For Ordered Product / Item</th><th>Component / Material Description</th><th style={{ width: "140px" }}>Required Qty</th><th style={{ width: "120px" }}>Unit</th><th>Remarks</th><th style={{ width: "85px" }}>Action</th></tr></thead>
                    <tbody>
                      {rows.map((row, index) => (
                        <tr key={row.id}>
                          <td>{index + 1}</td>
                          <td>
                            <select aria-label={`Ordered product for component ${index + 1}`} value={row.order_item_id || ""} onChange={(event) => updateRow(row.id, "order_item_id", event.target.value)}>
                              <option value="">Select ordered item</option>
                              {getOrderedItems(selectedOrder).map((item) => <option key={item.id} value={item.id}>{item.description} ({item.quantity} {item.unit})</option>)}
                            </select>
                          </td>
                          <td><input aria-label={`Component description ${index + 1}`} value={row.item_name} onChange={(event) => updateRow(row.id, "item_name", event.target.value)} placeholder="Enter component / material" /></td>
                          <td><input aria-label={`Quantity ${index + 1}`} type="number" min="0" step="any" value={row.quantity} onChange={(event) => updateRow(row.id, "quantity", event.target.value)} placeholder="0" /></td>
                          <td><input aria-label={`Unit ${index + 1}`} value={row.unit} onChange={(event) => updateRow(row.id, "unit", event.target.value)} placeholder="kg, m, Nos" /></td>
                          <td><input aria-label={`Remarks ${index + 1}`} value={row.notes} onChange={(event) => updateRow(row.id, "notes", event.target.value)} placeholder="Optional" /></td>
                          <td><button type="button" className="bom-remove-button" onClick={() => removeRow(row.id)}>Delete</button></td>
                        </tr>
                      ))}
                      {!rows.length && <tr><td colSpan="7"><div className="bom-empty">No components added yet. Click “Add Item” to add components for the ordered products above.</div></td></tr>}
                    </tbody>
                  </table>
                </div>
                <div className="bom-editor-actions no-print">
                  <button type="button" className="quotation-secondary-button" onClick={addRow} disabled={!getOrderedItems(selectedOrder).length}>+ Add Component</button>
                  <div>
                    <button type="button" className="quotation-primary-button" disabled={saving || !dirty} onClick={saveBom}>{saving ? "Saving..." : "Save BOM"}</button>
                    <button type="button" className="quotation-primary-button bom-pdf-button" disabled={exporting || dirty || !rows.length} onClick={() => exportOrderPdf()}>{exporting ? "Preparing PDF..." : "Export Order PDF"}</button>
                  </div>
                </div>
              </section>
            )}
          </>
        )}
      </main>
    </div>
  );
}
