
import React from "react";
import "./Home.css";

import {
  LayoutDashboard,
  FileText,
  LogOut,
  ArrowUpRight,
  BriefcaseBusiness
} from "lucide-react";

function Home({ onOpenDashboard, onOpenQuotations, onLogout }) {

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
    }
  ];

  return (
    <div className="portal-container">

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

        {/* APPLICATIONS */}
        <section className="portal-modules">

          <div className="portal-section-heading">
            <div>
              <h3>Your Applications</h3>
              <p>Select a workspace to get started</p>
            </div>

            <span className="module-count">02 APPLICATIONS</span>
          </div>

          <div className="portal-module-grid">

            {modules.map((module) => {
              const Icon = module.icon;

              return (
                <button
                  key={module.number}
                  className={`portal-module-card ${module.color}`}
                  onClick={module.action}
                >

                  <div className="module-top">

                    <div className="module-icon">
                      <Icon size={25} strokeWidth={1.8} />
                    </div>

                    <span className="module-number">
                      {module.number}
                    </span>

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
