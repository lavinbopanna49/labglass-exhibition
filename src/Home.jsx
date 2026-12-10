import React, { useEffect, useState } from "react";
import { supabase } from "./supabase";
import "./Home.css";

import {
  LayoutDashboard,
  FileText,
  Factory,
  ShoppingCart,
  Truck,
  LogOut,
  ArrowUpRight,
  BriefcaseBusiness
} from "lucide-react";

// An order is finished once every allocated item has been dispatched.
function isFullyDispatched(order) {
  let data = order?.quotation_data;
  if (typeof data === "string") {
    try { data = JSON.parse(data); } catch { data = {}; }
  }
  const allocated = (data?.items || []).filter((item) =>
    ["manufacturing", "trading"].includes(String(item?.unitAllocation || "").trim().toLowerCase())
  );
  return allocated.length > 0 && allocated.every((item) => Boolean(item.dispatchedAt));
}

function Home({
  onOpenDashboard,
  onOpenQuotations,
  onOpenProductionQueue,
  onOpenTradingQueue,
  onOpenDispatch,
  onOpenOrders,
  onLogout,
  userRole = "employee"
}) {
  const [ongoingOrders, setOngoingOrders] = useState([]);
  const [ordersLoading, setOrdersLoading] = useState(true);
  const [ordersError, setOrdersError] = useState("");

  useEffect(() => {
    if (userRole !== "admin") { setOrdersLoading(false); return undefined; }
    let active = true;
    async function loadOngoingOrders() {
      setOrdersLoading(true);
      const { data, error } = await supabase
        .from("quotations")
        .select("id, iso_number, quotation_date, created_at, quotation_data")
        .eq("is_ordered", true)
        .order("created_at", { ascending: false });
      if (!active) return;
      if (error) {
        setOrdersError(error.message);
        setOngoingOrders([]);
      } else {
        setOrdersError("");
        // Filter before taking 6, so dispatched orders do not use up the places.
        setOngoingOrders((data || []).filter((order) => !isFullyDispatched(order)).slice(0, 6));
      }
      setOrdersLoading(false);
    }
    loadOngoingOrders();
    return () => { active = false; };
  }, [userRole]);
  const modules = [
    {
      title: "Exhibition Management",
      description:
        "Manage exhibitions, visitors, enquiries, customer information and follow-ups.",
      icon: LayoutDashboard,
      action: onOpenDashboard,
      label: "Open Dashboard",
      number: "01",
      color: "blue"
    },
    {
      title: "Quotations",
      description:
        "Create quotations, manage customer pricing and track quotation requests.",
      icon: FileText,
      action: onOpenQuotations,
      label: "Open Quotations",
      number: "02",
      color: "green"
    },
    {
      title: "Production Queue",
      description:
        "View quotation items allocated to Manufacturing and track the production workload.",
      icon: Factory,
      action: onOpenProductionQueue,
      label: "Open Production Queue",
      number: "03",
      color: "red"
    },
    {
      title: "Trading Queue",
      description:
        "View quotation items allocated to Trading and track the trading workload.",
      icon: ShoppingCart,
      action: onOpenTradingQueue,
      label: "Open Trading Queue",
      number: "04",
      color: "yellow"
    },
    {
      title: "Dispatch",
      description: "View items marked Ready for Dispatch in the Production Queue.",
      icon: Truck,
      action: onOpenDispatch,
      label: "Open Dispatch",
      number: "05",
      color: "grey"
    }
  ];

  const visibleModules = userRole === "admin" ? modules : modules.filter((module) => ["Exhibition Management", "Production Queue", "Dispatch"].includes(module.title));

  function getOrderStatuses(order) {
    let quotationData = order?.quotation_data;
    if (typeof quotationData === "string") {
      try { quotationData = JSON.parse(quotationData); } catch { quotationData = {}; }
    }
    const items = Array.isArray(quotationData?.items) ? quotationData.items : [];
    if (!items.length) return ["Ordered"];
    return [...new Set(items.map((item) => {
      if (item?.readyForDispatch === true) return "Ready for Dispatch";
      if (String(item?.unitAllocation || "").trim().toLowerCase() === "trading") return "Trading";
      return item?.productionStatus || "Work in Progress";
    }))];
  }

  function getStatusClass(status) {
    if (status === "Work in Progress") return "progress";
    if (status === "Quality Check") return "quality";
    if (status === "Packing") return "packing";
    if (status === "Ready for Dispatch") return "dispatch";
    if (status === "Trading") return "trading";
    return "ordered";
  }

  return (
    <div className="portal-container">
      <style>{`
        .portal-module-card.red { border-color: #fecaca !important; }
        .portal-module-card.red .module-icon {
          color: #b91c1c !important;
          background: #fee2e2 !important;
          border-color: #fecaca !important;
        }
        .portal-module-card.red .module-arrow {
          color: #b91c1c !important;
          background: #fee2e2 !important;
        }
        .portal-module-card.red:hover {
          border-color: #dc2626 !important;
          box-shadow: 0 12px 30px rgba(185, 28, 28, 0.12) !important;
        }
        .portal-module-card.red:hover .module-icon,
        .portal-module-card.red:hover .module-arrow {
          color: #fff !important;
          background: #b91c1c !important;
        }
        .portal-module-card.yellow { border-color: #fde68a !important; }
        .portal-module-card.yellow .module-icon {
          color: #a16207 !important;
          background: #fef3c7 !important;
          border-color: #fde68a !important;
        }
        .portal-module-card.yellow .module-arrow {
          color: #a16207 !important;
          background: #fef3c7 !important;
        }
        .portal-module-card.yellow:hover {
          border-color: #eab308 !important;
          box-shadow: 0 12px 30px rgba(161, 98, 7, 0.12) !important;
        }
        .portal-module-card.yellow:hover .module-icon,
        .portal-module-card.yellow:hover .module-arrow {
          color: #fff !important;
          background: #ca8a04 !important;
        }
        .portal-module-card.grey { border-color: #d1d5db !important; }
        .portal-module-card.grey .module-icon { color: #4b5563 !important; background: #f3f4f6 !important; border-color: #d1d5db !important; }
        .portal-module-card.grey .module-arrow { color: #4b5563 !important; background: #f3f4f6 !important; }
        .portal-module-card.grey:hover { border-color: #6b7280 !important; box-shadow: 0 12px 30px rgba(55, 65, 81, 0.12) !important; }
        .portal-module-card.grey:hover .module-icon, .portal-module-card.grey:hover .module-arrow { color: #fff !important; background: #4b5563 !important; }
      `}</style>
      {/* HEADER */}
      <header className="portal-header">
        <div className="portal-brand">
          <img
            src="/hsm-watermark.png"
            alt="HS Martin Logo"
            className="portal-logo"
          />

          <div className="portal-brand-text">
            <h2>H. S. Martin Process Systems Pvt. Ltd.</h2>
            <span>BUSINESS MANAGEMENT</span>
          </div>
        </div>

        <button className="portal-logout" onClick={onLogout}>
          <LogOut size={16} />
          <span>Logout</span>
        </button>
      </header>

      {/* MAIN CONTENT */}
      <main className="portal-main">
        {/* WELCOME SECTION */}
        <section className="portal-welcome">
          <div className="portal-eyebrow">
            <BriefcaseBusiness size={15} />
            <span>BUSINESS MANAGEMENT PORTAL</span>
          </div>

          <h1>
            Welcome to <span>HS Martin.</span>
          </h1>

          <p>
            <br />
          </p>
        </section>

        {userRole === "admin" && <section className="portal-ongoing-orders">
          <div className="portal-orders-heading">
            <div>
              <h3>Ongoing Orders</h3>
              <p>Customer orders currently marked as ordered</p>
            </div>
            <button type="button" className="portal-view-orders" onClick={onOpenOrders}>
              View all orders <ArrowUpRight size={16} />
            </button>
          </div>

          {ordersLoading ? (
            <div className="portal-orders-empty">Loading ongoing orders...</div>
          ) : ordersError ? (
            <div className="portal-orders-empty portal-orders-error">{ordersError}</div>
          ) : ongoingOrders.length === 0 ? (
            <div className="portal-orders-empty">No ongoing orders found.</div>
          ) : (
            <div className="portal-orders-list">
              {ongoingOrders.map((order) => (
                <button key={order.id} type="button" className="portal-order-row" onClick={onOpenOrders}>
                  <span className="portal-order-icon"><FileText size={18} /></span>
                  <span className="portal-order-main">
                    <strong>{order.iso_number || "ISO number pending"}</strong>
                    <small>Internal order reference</small>
                  </span>
                  <span className="portal-order-statuses">
                    {getOrderStatuses(order).map((status) => (
                      <span key={status} className={`portal-order-status ${getStatusClass(status)}`}>{status}</span>
                    ))}
                  </span>
                  <span className="portal-order-date">{order.quotation_date || "—"}</span>
                  <ArrowUpRight className="portal-order-arrow" size={17} />
                </button>
              ))}
            </div>
          )}
        </section>}

        {/* APPLICATIONS */}
        <section className="portal-modules">
          <div className="portal-section-heading">
            <div>
              <h3>Your Applications</h3>
              <p>Select a workspace to get started</p>
            </div>

            <span className="module-count">{visibleModules.length.toString().padStart(2, "0")} APPLICATIONS</span>
          </div>

          <div className="portal-module-grid">
            {visibleModules.map((module) => {
              const Icon = module.icon;

              return (
                <button
                  key={module.number}
                  type="button"
                  className={`portal-module-card ${module.color}`}
                  onClick={module.action}
                >
                  <div className="module-top">
                    <div className="module-icon">
                      <Icon size={25} strokeWidth={1.8} />
                    </div>

                    <span className="module-number">{module.number}</span>
                  </div>

                  <div className="module-content">
                    <h2>{module.title}</h2>
                    <p>{module.description}</p>
                  </div>

                  <div className="module-bottom">
                    <span>{module.label}</span>

                    <div className="module-arrow">
                      <ArrowUpRight size={19} />
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </section>


      </main>

      {/* FOOTER */}
      <footer className="portal-footer">
        <span>H. S. Martin Process Systems Pvt. Ltd.</span>
        <span>www.hsmartin-india.com</span>
      </footer>
    </div>
  );
}

export default Home;