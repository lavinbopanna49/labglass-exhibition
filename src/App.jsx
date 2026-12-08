import React, { useState, useEffect, useRef } from "react";
import { supabase } from "./supabase";
import Dashboard from "./Dashboard.jsx";
import Login from "./Login.jsx";
import Home from "./Home.jsx";
import Quotation from "./Quotation.jsx";

// Shows an error on screen if a page crashes, instead of failing silently.
class PageErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    console.error("[APP] Page crashed:", error, info);
  }

  render() {
    if (this.state.error) {
      return (
        <div style={{ padding: 24, fontFamily: "sans-serif" }}>
          <h2>This page crashed</h2>
          <pre style={{ whiteSpace: "pre-wrap", color: "#b00020" }}>
            {String(this.state.error?.stack || this.state.error)}
          </pre>
          <button type="button" onClick={this.props.onBack}>
            Back to Home
          </button>
        </div>
      );
    }

    return this.props.children;
  }
}

// Stops a click from submitting a form or following a link.
function stopDefault(event) {
  if (event && typeof event.preventDefault === "function") {
    event.preventDefault();
    event.stopPropagation();
  }
}

function App() {
  const [session, setSession] = useState(null);
  const [checkingSession, setCheckingSession] = useState(true);
  const [currentPage, setCurrentPage] = useState("home");

  const currentPageRef = useRef("home");
  const historyReadyRef = useRef(false);

  function changePage(page) {
    console.log("[APP] page →", page);
    currentPageRef.current = page;
    setCurrentPage(page);
  }

  // LOG PAGE LOADS AND UNLOADS
  useEffect(() => {
    const nav = performance.getEntriesByType("navigation")[0];
    console.log("[APP] app loaded, load type:", nav?.type);

    function onPageHide(event) {
      console.log("[APP] page is UNLOADING, bfcache:", event.persisted);
    }

    window.addEventListener("pagehide", onPageHide);
    return () => window.removeEventListener("pagehide", onPageHide);
  }, []);

  // CHECK LOGIN SESSION
  useEffect(() => {
    async function checkSession() {
      const { data, error } = await supabase.auth.getSession();

      if (error) {
        console.log("[APP] getSession error:", error.message);
      } else {
        setSession(data.session);
      }

      setCheckingSession(false);
    }

    checkSession();

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, newSession) => {
      console.log("[APP] auth event:", event, "logged in:", Boolean(newSession));
      setSession(newSession);

      if (!newSession) {
        historyReadyRef.current = false;
        changePage("home");
      }
    });

    return () => {
      subscription.unsubscribe();
    };
  }, []);

  const isLoggedIn = Boolean(session);

  // SET UP BROWSER HISTORY AFTER LOGIN
  useEffect(() => {
    if (!isLoggedIn) {
      historyReadyRef.current = false;
      return;
    }

    if (!historyReadyRef.current) {
      historyReadyRef.current = true;

      const currentUrl =
        window.location.pathname +
        window.location.search +
        window.location.hash;

      window.history.replaceState({ appScreen: "login" }, "", currentUrl);
      window.history.pushState({ appScreen: "home" }, "", currentUrl);

      changePage("home");
    }

    function handlePopState(event) {
      const screen = event.state?.appScreen;
      console.log("[APP] popstate:", screen);

      if (!screen) return;

      if (screen === "overview") {
        if (currentPageRef.current === "dashboard") {
          window.dispatchEvent(new Event("app-back-to-overview"));
        } else {
          changePage("dashboard");
        }
        return;
      }

      if (screen === "home") {
        changePage("home");
        return;
      }

      if (screen === "dashboard") {
        changePage("dashboard");
        return;
      }

      if (screen === "quotation") {
        changePage("quotation");
        return;
      }

      if (screen === "orders") {
        changePage("orders");
        return;
      }

      if (screen === "production") {
        changePage("production");
        return;
      }

      if (screen === "trading") {
        changePage("trading");
        return;
      }

      if (screen === "dispatch") {
        changePage("dispatch");
        return;
      }

      if (screen === "login") {
        console.log("[APP] signing out because Back reached login");
        supabase.auth.signOut();
      }
    }

    window.addEventListener("popstate", handlePopState);

    return () => {
      window.removeEventListener("popstate", handlePopState);
    };
  }, [isLoggedIn]);

  // OPEN EXHIBITION DASHBOARD
  function openDashboard(event) {
    stopDefault(event);
    console.log("[APP] Dashboard button clicked");

    if (currentPageRef.current === "dashboard") return;

    const currentUrl = window.location.href;

    window.history.pushState({ appScreen: "overview" }, "", currentUrl);
    window.history.pushState({ appScreen: "dashboard" }, "", currentUrl);

    changePage("dashboard");
  }

  // OPEN QUOTATIONS
  function openQuotations(event) {
    stopDefault(event);
    console.log("[APP] Quotations button clicked");

    if (currentPageRef.current === "quotation") return;

    window.history.pushState(
      { appScreen: "quotation" },
      "",
      window.location.href
    );

    changePage("quotation");
  }

  // OPEN ONGOING ORDERS FROM THE HOMEPAGE
  function openOrders(event) {
    stopDefault(event);
    if (currentPageRef.current === "orders") return;
    window.history.pushState({ appScreen: "orders" }, "", window.location.href);
    changePage("orders");
  }

  // OPEN PRODUCTION QUEUE AS A MAIN-LEVEL APP PAGE
  function openProductionQueue(event) {
    stopDefault(event);
    console.log("[APP] Production Queue button clicked");

    if (currentPageRef.current === "production") return;

    window.history.pushState(
      { appScreen: "production" },
      "",
      window.location.href
    );

    changePage("production");
  }

  // OPEN TRADING QUEUE AS A MAIN-LEVEL APP PAGE
  function openTradingQueue(event) {
    stopDefault(event);
    console.log("[APP] Trading Queue button clicked");

    if (currentPageRef.current === "trading") return;

    window.history.pushState(
      { appScreen: "trading" },
      "",
      window.location.href
    );

    changePage("trading");
  }

  // OPEN DISPATCH AS A MAIN-LEVEL APP PAGE
  function openDispatch(event) {
    stopDefault(event);
    if (currentPageRef.current === "dispatch") return;
    window.history.pushState({ appScreen: "dispatch" }, "", window.location.href);
    changePage("dispatch");
  }

  // RETURN TO HOME FROM QUOTATIONS OR QUEUES
  function returnHome(event) {
    stopDefault(event);

    const currentScreen = window.history.state?.appScreen;
    if (currentScreen === "quotation" || currentScreen === "orders" || currentScreen === "production" || currentScreen === "trading" || currentScreen === "dispatch") {
      window.history.back();
    } else {
      changePage("home");
    }
  }

  // LOGOUT
  async function logout(event) {
    stopDefault(event);
    console.log("[APP] Logout clicked");

    const { error } = await supabase.auth.signOut();

    if (error) {
      alert(error.message);
    }
  }

  // CONFIRM BEFORE CLOSING OR LEAVING WEBSITE
  useEffect(() => {
    function confirmLeaving(event) {
      event.preventDefault();
      event.returnValue = "";
    }

    window.addEventListener("beforeunload", confirmLeaving);

    return () => {
      window.removeEventListener("beforeunload", confirmLeaving);
    };
  }, []);

  if (checkingSession) {
    return <p>Checking login...</p>;
  }

  if (!session) {
    return <Login onLogin={() => {}} onBack={() => {}} />;
  }

  if (currentPage === "home") {
    return (
      <Home
        onOpenDashboard={openDashboard}
        onOpenQuotations={openQuotations}
        onOpenProductionQueue={openProductionQueue}
        onOpenTradingQueue={openTradingQueue}
        onOpenDispatch={openDispatch}
        onOpenOrders={openOrders}
        onLogout={logout}
      />
    );
  }

  if (currentPage === "quotation") {
    return (
      <PageErrorBoundary onBack={() => changePage("home")}>
        <Quotation onClose={returnHome} />
      </PageErrorBoundary>
    );
  }

  if (currentPage === "orders") {
    return (
      <PageErrorBoundary onBack={() => changePage("home")}>
        <Quotation initialMode="orders" onClose={returnHome} />
      </PageErrorBoundary>
    );
  }

  if (currentPage === "production") {
    return (
      <PageErrorBoundary onBack={() => changePage("home")}>
        <Quotation initialMode="production" onClose={returnHome} />
      </PageErrorBoundary>
    );
  }

  if (currentPage === "trading") {
    return (
      <PageErrorBoundary onBack={() => changePage("home")}>
        <Quotation initialMode="trading" onClose={returnHome} />
      </PageErrorBoundary>
    );
  }

  if (currentPage === "dispatch") {
    return (
      <PageErrorBoundary onBack={() => changePage("home")}>
        <Quotation initialMode="dispatch" onClose={returnHome} />
      </PageErrorBoundary>
    );
  }

  return (
    <PageErrorBoundary onBack={() => changePage("home")}>
      <Dashboard />
    </PageErrorBoundary>
  );
}

export default App;
