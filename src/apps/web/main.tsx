import React, { Suspense, lazy } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Route, Routes, Navigate } from 'react-router-dom'
import './styles/globals.css'
import './styles/editorial.css' // VS Code Modern Dark — applied app-wide
import 'leaflet/dist/leaflet.css'
import '@xyflow/react/dist/style.css'
import { AuthProvider, useAuth } from './contexts/AuthContext.js'
import { WebSocketProvider } from './contexts/WebSocketContext.js'
import { SessionProvider } from './contexts/SessionContext.js'
import { AuthGuard } from './layouts/AuthGuard.js'
import { AppShell } from './layouts/AppShell.js'
import { PricingPage } from './routes/PricingPage.js'
import { LoginPage } from './routes/LoginPage.js'
import { OnboardingPage } from './routes/OnboardingPage.js'
import { SettingsPage } from './routes/SettingsPage.js'
import { RealtimeNotifications } from './components/RealtimeNotifications.js'

// Lazy-load chat so markdown/actions stay out of the initial shell bundle.
const ChatPage = lazy(async () => ({ default: (await import('./routes/ChatPage.js')).ChatPage }))
const WorkspaceDashboard = lazy(async () => ({ default: (await import('./WorkspaceDashboard.js')).WorkspaceDashboard }))
const MetaRealtimeDashboard = lazy(async () => ({ default: (await import('./MetaRealtimeDashboard.js')).MetaRealtimeDashboard }))
const AdminPanel = lazy(async () => ({ default: (await import('./AdminPanel.js')).AdminPanel }))
const MonitoringDashboard = lazy(async () => ({ default: (await import('./MonitoringDashboard.js')).MonitoringDashboard }))
const SystemsCheck = lazy(async () => ({ default: (await import('./SystemsCheck.js')).SystemsCheck }))
const Integrations = lazy(async () => ({ default: (await import('./components/Integrations.js')).Integrations }))
const BrandMemory = lazy(async () => ({ default: (await import('./components/BrandMemory.js')).BrandMemory }))
const ContentLibrary = lazy(async () => ({ default: (await import('./components/ContentLibrary.js')).ContentLibrary }))
const ContentCalendar = lazy(async () => ({ default: (await import('./ContentCalendar.js')).ContentCalendar }))
const IntelPage = lazy(async () => ({ default: (await import('./intel/IntelPage.js')).IntelPage }))
const WorkflowList = lazy(async () => ({ default: (await import('./workflows/WorkflowList.js')).WorkflowList }))
const WorkflowBuilder = lazy(async () => ({ default: (await import('./workflows/WorkflowBuilder.js')).WorkflowBuilder }))
const RoutineEditor = lazy(async () => ({ default: (await import('./workflows/RoutineEditor.js')).RoutineEditor }))
const DataBrowser = lazy(async () => ({ default: (await import('./data/DataBrowser.js')).DataBrowser }))

function Loading() {
  return (
    <div style={{
      height: '100vh',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      background: 'transparent',
      color: '#e8e8ed',
      fontFamily: "'Space Grotesk', sans-serif",
    }}>
      <span className="brand-wordmark" style={{
        fontSize: '32px',
        opacity: 0.6,
      }}>
        nxflo
      </span>
    </div>
  )
}

/**
 * Gate admin routes on super-user role.
 *   - Not logged in: bounce to /login.
 *   - Logged in + NOT super-user: bounce to /chat.
 *   - Logged in + isSuperuser=true: render children.
 * Server-side `requireAdmin` enforces the real check; this stops non-supers
 * from stumbling into the admin UI by typing the URL.
 */
function SuperuserGuard({ children }: { children: React.ReactNode }) {
  const { session, isLoading } = useAuth()
  if (isLoading) return <Loading />
  if (!session) return <Navigate to="/login" replace />
  if (!session.isSuperuser) return <Navigate to="/chat" replace />
  return <>{children}</>
}

function AppRoutes() {
  return (
    <Routes>
      {/* Public routes — no shell */}
      <Route path="/login" element={
        <LoginPage />
      } />
      <Route path="/onboarding" element={
        <OnboardingPage />
      } />
      <Route path="/pricing" element={<PricingPage />} />

      {/* Protected routes — AuthGuard + AppShell */}
      <Route element={<AuthGuard />}>
        <Route element={<AppShell />}>
          <Route index element={<Navigate to="/chat" replace />} />
          <Route path="/chat" element={
            <Suspense fallback={<Loading />}>
              <ChatPage />
            </Suspense>
          } />
          <Route path="/analytics" element={
            <Suspense fallback={<Loading />}>
              <WorkspaceDashboard />
            </Suspense>
          } />
          <Route path="/analytics/meta" element={
            <Suspense fallback={<Loading />}>
              <MetaRealtimeDashboard />
            </Suspense>
          } />
          <Route path="/analytics/content" element={
            <Suspense fallback={<Loading />}>
              <ContentCalendar />
            </Suspense>
          } />
          <Route path="/dashboard" element={<Navigate to="/analytics" replace />} />
          <Route path="/integrations" element={
            <Suspense fallback={<Loading />}>
              <Integrations />
            </Suspense>
          } />
          <Route path="/memory" element={
            <Suspense fallback={<Loading />}>
              <BrandMemory />
            </Suspense>
          } />
          <Route path="/library" element={
            <Suspense fallback={<Loading />}>
              <ContentLibrary />
            </Suspense>
          } />
          <Route path="/data" element={
            <Suspense fallback={<Loading />}>
              <DataBrowser />
            </Suspense>
          } />
          <Route path="/workflows" element={
            <Suspense fallback={<Loading />}>
              <WorkflowList />
            </Suspense>
          } />
          <Route path="/workflows/new" element={
            <Suspense fallback={<Loading />}>
              <RoutineEditor />
            </Suspense>
          } />
          <Route path="/workflows/:id" element={
            <Suspense fallback={<Loading />}>
              <WorkflowBuilder />
            </Suspense>
          } />
          <Route path="/settings" element={<SettingsPage />} />
        </Route>
      </Route>

      {/* Intel — super-user-only geo dashboard inside AppShell */}
      <Route element={<AuthGuard />}>
        <Route element={<AppShell />}>
          <Route path="/intel" element={<Navigate to="/intel/auto/sioux-falls" replace />} />
          <Route path="/intel/:vertical/:market" element={
            <SuperuserGuard>
              <Suspense fallback={<Loading />}>
                <IntelPage />
              </Suspense>
            </SuperuserGuard>
          } />
        </Route>
      </Route>

      {/* Admin routes — standalone, no shell, super-user gated */}
      <Route path="/admin" element={
        <SuperuserGuard>
          <Suspense fallback={<Loading />}>
            <AdminPanel />
          </Suspense>
        </SuperuserGuard>
      } />
      <Route path="/admin/monitoring" element={
        <SuperuserGuard>
          <Suspense fallback={<Loading />}>
            <MonitoringDashboard />
          </Suspense>
        </SuperuserGuard>
      } />
      <Route path="/systems" element={
        <Suspense fallback={<Loading />}>
          <SystemsCheck />
        </Suspense>
      } />

      <Route path="/*" element={<Navigate to="/chat" replace />} />
    </Routes>
  )
}

const root = document.getElementById('root')!
createRoot(root).render(
  <BrowserRouter>
    <AuthProvider>
      <WebSocketProvider>
        <SessionProvider>
          <AppRoutes />
          <RealtimeNotifications />
        </SessionProvider>
      </WebSocketProvider>
    </AuthProvider>
  </BrowserRouter>,
)
