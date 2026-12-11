import React, { useEffect, useState } from "react";
import { supabase } from "./supabase";
import "./DeadlinesBox.css";

const MAX_ROWS = 8;
const ALLOCATED = ["manufacturing", "trading"];

function parseData(value) {
  if (typeof value !== "string") return value || {};
  try { return JSON.parse(value) || {}; } catch { return {}; }
}

// Whole days from today to a "YYYY-MM-DD" date. Negative means overdue.
function daysLeft(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value || "");
  if (!match) return null;
  const now = new Date();
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((Date.UTC(match[1], match[2] - 1, match[3]) - today) / 86400000);
}

function formatDate(value) {
  const [y, m, d] = value.slice(0, 10).split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

// Admins read ordered quotations. Employees only read employee_jobs (one row per item).
async function loadOrders(isAdmin) {
  if (isAdmin) {
    const { data, error } = await supabase
      .from("quotations")
      .select("id, iso_number, quotation_data")
      .eq("is_ordered", true);
    if (error) throw error;
    return (data || []).map((row) => ({
      key: row.id,
      iso: row.iso_number,
      items: parseData(row.quotation_data).items || [],
    }));
  }

  const { data, error } = await supabase
    .from("employee_jobs")
    .select("id, iso_number, product, unit_allocation, due_date, dispatched_at");
  if (error) throw error;

  const orders = new Map();
  (data || []).forEach((row) => {
    const key = row.iso_number || row.id;
    if (!orders.has(key)) orders.set(key, { key, iso: row.iso_number, items: [] });
    orders.get(key).items.push({
      description: row.product,
      unitAllocation: row.unit_allocation,
      dueDate: row.due_date,
      dispatchedAt: row.dispatched_at,
    });
  });
  return [...orders.values()];
}

// One row per order, showing its nearest due date among items not yet dispatched.
function summarise(orders) {
  const rows = [];
  let undated = 0;

  orders.forEach((order) => {
    const allocated = order.items.filter((item) =>
      ALLOCATED.includes(String(item?.unitAllocation || "").trim().toLowerCase())
    );
    // Same rule as Ongoing Orders: finished once every allocated item is dispatched.
    if (allocated.length && allocated.every((item) => item.dispatchedAt)) return;

    const pending = order.items.filter((item) => !item?.dispatchedAt);
    const dated = pending
      .map((item) => ({ item, days: daysLeft(item?.dueDate) }))
      .filter((entry) => entry.days !== null)
      .sort((a, b) => a.days - b.days);

    undated += pending.length - dated.length;
    if (!dated.length) return;

    rows.push({
      key: order.key,
      iso: order.iso,
      product: dated[0].item.description || "Item",
      dueDate: dated[0].item.dueDate,
      days: dated[0].days,
      others: pending.length - 1,
    });
  });

  rows.sort((a, b) => a.days - b.days);
  return { rows, undated };
}

function countdown(days) {
  if (days < 0) return `${-days} ${days === -1 ? "day" : "days"} overdue`;
  if (days === 0) return "Due today";
  if (days === 1) return "Due tomorrow";
  return `${days} days left`;
}

function urgency(days) {
  if (days < 0) return "overdue";
  if (days <= 7) return "soon";
  return "later";
}

function DeadlinesBox({ isAdmin, onSelect }) {
  const [state, setState] = useState({ loading: true, error: "", rows: [], undated: 0 });

  useEffect(() => {
    let active = true;

    async function refresh() {
      try {
        const orders = await loadOrders(isAdmin);
        if (active) setState({ loading: false, error: "", ...summarise(orders) });
      } catch (error) {
        if (active) {
          setState({ loading: false, error: error.message || "Could not load deadlines.", rows: [], undated: 0 });
        }
      }
    }

    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      active = false;
      window.removeEventListener("focus", refresh);
    };
  }, [isAdmin]);

  const { loading, error, rows, undated } = state;
  const overdue = rows.filter((row) => row.days < 0).length;

  return (
    <aside className="portal-deadlines" aria-labelledby="portal-deadlines-title">
      <div className="portal-deadlines-heading">
        <h3 id="portal-deadlines-title">Approaching Deadlines</h3>
        {overdue > 0 && <p>{overdue} {overdue === 1 ? "order is" : "orders are"} overdue</p>}
      </div>

      {loading ? (
        <div className="portal-orders-empty">Loading deadlines...</div>
      ) : error ? (
        <div className="portal-orders-empty portal-orders-error">{error}</div>
      ) : rows.length === 0 ? (
        <div className="portal-orders-empty">No open orders have a due date.</div>
      ) : (
        <ul className="portal-deadline-list">
          {rows.slice(0, MAX_ROWS).map((row) => (
            <li key={row.key}>
              <button type="button" className="portal-deadline-row" onClick={onSelect}>
                <span className="portal-deadline-top">
                  <strong>{row.iso || "ISO number pending"}</strong>
                  <span className={`portal-deadline-pill ${urgency(row.days)}`}>{countdown(row.days)}</span>
                </span>
                <span className="portal-deadline-product">{row.product}</span>
                <small>
                  {formatDate(row.dueDate)}
                  {row.others > 0 && ` · ${row.others} more ${row.others === 1 ? "item" : "items"}`}
                </small>
              </button>
            </li>
          ))}
        </ul>
      )}

      {rows.length > MAX_ROWS && (
        <p className="portal-deadline-note">{rows.length - MAX_ROWS} more with later dates</p>
      )}
      {undated > 0 && (
        <p className="portal-deadline-note">
          {undated} open {undated === 1 ? "item has" : "items have"} no due date
        </p>
      )}
    </aside>
  );
}

export default DeadlinesBox;