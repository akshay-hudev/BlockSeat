import React, { Suspense, lazy, useEffect } from "react";
import { Link, Navigate, Route, Routes, useLocation } from "react-router-dom";
import Layout from "./components/Layout";
import ErrorBoundary from "./components/ErrorBoundary";
import { EmptyState, Loading } from "./components/StateViews";
import api from "./services/api";
import { updateRoles, useAuth } from "./services/auth";

const Home = lazy(() => import("./pages/Home"));
const EventPage = lazy(() => import("./pages/EventPage"));
const Login = lazy(() => import("./pages/Login"));
const MyTickets = lazy(() => import("./pages/MyTickets"));
const TicketQR = lazy(() => import("./pages/TicketQR"));
const ResellTicket = lazy(() => import("./pages/ResellTicket"));
const GateScanner = lazy(() => import("./pages/GateScanner"));
const VerifyTicket = lazy(() => import("./pages/VerifyTicket"));
const Admin = lazy(() => import("./pages/Admin"));

function RequireAuth({ children }) {
  const { isAuthed } = useAuth();
  const location = useLocation();
  return isAuthed ? children : <Navigate to="/login" replace state={{ from: location.pathname }} />;
}

function NotFound() {
  return (
    <EmptyState title="Page not found" action={<Link className="btn btn-primary" to="/">Back to events</Link>}>
      The page you were looking for does not exist.
    </EmptyState>
  );
}

export default function App() {
  const location = useLocation();
  const { isAuthed } = useAuth();

  // Roles can change after sign-in (an admin grants gate access), so refresh them on load.
  useEffect(() => {
    if (isAuthed) api.get("/auth/me").then(({ data }) => updateRoles(data.user.roles)).catch(() => {});
  }, [isAuthed]);

  // Move focus to the main region on navigation so screen readers announce the new page.
  useEffect(() => {
    document.getElementById("main")?.focus({ preventScroll: true });
  }, [location.pathname]);

  return (
    <Layout>
      <ErrorBoundary key={location.pathname}>
        <Suspense fallback={<Loading />}>
          <Routes>
            <Route path="/" element={<Home />} />
            <Route path="/events/:eventId" element={<EventPage />} />
            <Route path="/login" element={<Login />} />
            <Route path="/verify" element={<VerifyTicket />} />
            <Route path="/tickets" element={<RequireAuth><MyTickets /></RequireAuth>} />
            <Route path="/tickets/:tokenId/qr" element={<RequireAuth><TicketQR /></RequireAuth>} />
            <Route path="/tickets/:tokenId/resell" element={<RequireAuth><ResellTicket /></RequireAuth>} />
            <Route path="/gate" element={<RequireAuth><GateScanner /></RequireAuth>} />
            <Route path="/admin" element={<RequireAuth><Admin /></RequireAuth>} />
            <Route path="*" element={<NotFound />} />
          </Routes>
        </Suspense>
      </ErrorBoundary>
    </Layout>
  );
}
