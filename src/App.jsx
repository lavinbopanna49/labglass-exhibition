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

function pageFromPath(pathname) {
  const path = pathname.replace(/\/+$/, "") || "/";
  switch (path) {
    case "/":
    case "/home":
      return "home";
    case "/dashboard":
    case "/dashboard/overview":
      return "dashboard";
    case "/quotations":
      return "quotation";
    case "/orders":
      return "orders";
    case "/production":
      return "production";
    case "/trading":
      return "trading";
    case "/dispatch":
      return "dispatch";
    default:
      return "home";
  }
}

function pathForPage(page) {
  switch (page) {
    case "dashboard": return "/dashboard";
    case "quotation": return "/quotations";
    case "orders": return "/orders";
    case "production": return "/production";
    case "trading": return "/trading";
    case "dispatch": return "/dispatch";
    default: return "/";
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
  const [currentPage, setCurrentPage] = useState(() => pageFromPath(window.location.pathname));
  const [userRole, setUserRole] = useState(null);
  const [roleLoading, setRoleLoading] = useState(true);

  const currentPageRef = useRef(currentPage);
  const historyReadyRef = useRef(false);

  function changePage(page) {
    console.log("[APP] page →", page);
    currentPageRef.current = page;
    setCurrentPage(page);
  }

  // Every main application screen has a real, distinct URL.
  // Browser Back/Forward follows these URLs; it is not simulated with
  // multiple history entries that all point to the same address.
  function navigatePage(page, { replace = false } = {}) {
    const path = pathForPage(page);
    const currentPath = window.location.pathname.replace(/\/+$/, "") || "/";
    if (currentPath !== path) {
      window.history[replace ? "replaceState" : "pushState"](
        { appRoute: page },
        "",
        path
      );
    } else {
      window.history.replaceState({ appRoute: page }, "", path);
    }
    changePage(page);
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
        window.history.replaceState({ appRoute: "home" }, "", "/");
      }
    });

    return () => subscription.unsubscribe();
  }, []);

  const isLoggedIn = Boolean(session);

  // Resolve the role only when the authenticated user changes. This prevents
  // TOKEN_REFRESHED from unmounting Quotation when the tab regains focus.
  const sessionUserId = session?.user?.id ?? null;

  useEffect(() => {
    let active = true;

    async function loadRole() {
      if (!sessionUserId) {
        setUserRole(null);
        setRoleLoading(false);
        return;
      }

      setRoleLoading(true);
      const { data, error } = await supabase.rpc("get_user_role");
      if (!active) return;

      if (error) {
        console.error("[APP] Could not load user role:", error.message);
        setUserRole("employee");
      } else {
        setUserRole(data === "admin" ? "admin" : "employee");
      }
      setRoleLoading(false);
    }

    loadRole();
    return () => { active = false; };
  }, [sessionUserId]);

  const allowedForRole = (page) =>
    userRole === "admin" ||
    ["home", "dashboard", "production", "dispatch"].includes(page);

  useEffect(() => {
    if (!roleLoading && userRole === "employee" && !allowedForRole(currentPage)) {
      navigatePage("home", { replace: true });
    }
  }, [roleLoading, userRole, currentPage]);

  // Initialize the current route after login and listen to real URL changes.
  useEffect(() => {
    if (!isLoggedIn) {
      historyReadyRef.current = false;
      return;
    }
    if (roleLoading) return;

    if (!historyReadyRef.current) {
      historyReadyRef.current = true;
      const page = pageFromPath(window.location.pathname);
      const permittedPage =
        userRole === "employee" && !allowedForRole(page) ? "home" : page;

      window.history.replaceState(
        { appRoute: permittedPage },
        "",
        pathForPage(permittedPage)
      );
      changePage(permittedPage);
    }

    function handlePopState() {
      const page = pageFromPath(window.location.pathname);
      console.log("[APP] browser navigation →", page);

      if (!allowedForRole(page)) {
        navigatePage("home", { replace: true });
        return;
      }

      // The dashboard has an internal Overview view. Preserve its existing
      // Back-to-Overview behavior while using a distinct URL for that entry.
      if (
        window.location.pathname === "/dashboard/overview" &&
        currentPageRef.current === "dashboard"
      ) {
        window.dispatchEvent(new Event("app-back-to-overview"));
        return;
      }

      changePage(page);
    }

    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, [isLoggedIn, userRole, roleLoading]);

  // OPEN EXHIBITION DASHBOARD
  function openDashboard(event) {
    stopDefault(event);
    if (currentPageRef.current === "dashboard") return;

    // Keep the dashboard's Overview entry available to its existing handler.
    window.history.pushState({ appRoute: "dashboard-overview" }, "", "/dashboard/overview");
    window.history.pushState({ appRoute: "dashboard" }, "", "/dashboard");
    changePage("dashboard");
  }

  function openQuotations(event) {
    stopDefault(event);
    if (userRole !== "admin" || currentPageRef.current === "quotation") return;
    navigatePage("quotation");
  }

  function openOrders(event) {
    stopDefault(event);
    if (userRole !== "admin" || currentPageRef.current === "orders") return;
    navigatePage("orders");
  }

  function openProductionQueue(event) {
    stopDefault(event);
    if (currentPageRef.current === "production") return;
    navigatePage("production");
  }

  function openTradingQueue(event) {
    stopDefault(event);
    if (userRole !== "admin" || currentPageRef.current === "trading") return;
    navigatePage("trading");
  }

  function openDispatch(event) {
    stopDefault(event);
    if (currentPageRef.current === "dispatch") return;
    navigatePage("dispatch");
  }

  // App-level Back buttons always have a fixed destination: the homepage.
  function returnHome(eventOrOptions) {
    if (eventOrOptions?.fromHistory) {
      // Quotation consumed the browser popstate after the URL had already
      // returned to the previous app route.
      changePage("home");
      return;
    }
    stopDefault(eventOrOptions);
    navigatePage("home", { replace: true });
  }

  // LOGOUT
  async function logout(event) {
    stopDefault(event);
    console.log("[APP] Logout clicked");
    const { error } = await supabase.auth.signOut();
    if (error) alert(error.message);
  }

  // CONFIRM BEFORE CLOSING OR LEAVING WEBSITE (existing behavior retained).
  useEffect(() => {
    function confirmLeaving(event) {
      event.preventDefault();
      event.returnValue = "";
    }
    window.addEventListener("beforeunload", confirmLeaving);
    return () => window.removeEventListener("beforeunload", confirmLeaving);
  }, []);

  if (checkingSession || (session && roleLoading)) {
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
        userRole={userRole}
      />
    );
  }

  if (currentPage === "quotation" && userRole === "admin") {
    return (
      <PageErrorBoundary onBack={() => navigatePage("home", { replace: true })}>
        <Quotation onClose={returnHome} userRole={userRole} />
      </PageErrorBoundary>
    );
  }

  if (currentPage === "orders" && userRole === "admin") {
    return (
      <PageErrorBoundary onBack={() => navigatePage("home", { replace: true })}>
        <Quotation initialMode="orders" onClose={returnHome} userRole={userRole} />
      </PageErrorBoundary>
    );
  }

  if (currentPage === "production") {
    return (
      <PageErrorBoundary onBack={() => navigatePage("home", { replace: true })}>
        <Quotation initialMode="production" onClose={returnHome} userRole={userRole} />
      </PageErrorBoundary>
    );
  }

  if (currentPage === "trading" && userRole === "admin") {
    return (
      <PageErrorBoundary onBack={() => navigatePage("home", { replace: true })}>
        <Quotation initialMode="trading" onClose={returnHome} userRole={userRole} />
      </PageErrorBoundary>
    );
  }

  if (currentPage === "dispatch") {
    return (
      <PageErrorBoundary onBack={() => navigatePage("home", { replace: true })}>
        <Quotation initialMode="dispatch" onClose={returnHome} userRole={userRole} />
      </PageErrorBoundary>
    );
  }

  return (
    <PageErrorBoundary onBack={() => navigatePage("home", { replace: true })}>
      <Dashboard userRole={userRole} />
    </PageErrorBoundary>
  );
}

export default App;
