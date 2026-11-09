import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { Navigate, Route, Routes } from 'react-router-dom'
import { BrowserRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import './i18n/index.js'
import './styles/tokens.css'
import { App } from './App.js'
import { ErrorBoundary } from './components/ErrorBoundary.js'
import { installWebErrorReporting } from './lib/web-log.js'
import { RequireAuth } from './components/RequireAuth.js'
import { ProfilePage } from './pages/ProfilePage.js'
import { ModelsPage } from './pages/ModelsPage.js'
import { PersonasPage } from './pages/PersonasPage.js'
import { SkillsPage } from './pages/SkillsPage.js'
import { McpServersPage } from './pages/McpServersPage.js'
import { RoomsPage } from './pages/RoomsPage.js'
import { RoomPage } from './pages/RoomPage.js'
import { SetupPage } from './pages/SetupPage.js'
import { LoginPage } from './pages/LoginPage.js'
import { RegisterPage } from './pages/RegisterPage.js'
import { InvitePage } from './pages/InvitePage.js'
import { AdminIndex, AdminShell } from './pages/admin/AdminShell.js'
import { AdminAccountsPage } from './pages/admin/AdminAccountsPage.js'
import { AdminDepartmentsPage } from './pages/admin/AdminDepartmentsPage.js'
import { AdminRolesPage } from './pages/admin/AdminRolesPage.js'
import { AdminRoomsPage } from './pages/admin/AdminRoomsPage.js'
import { AdminSettingsPage } from './pages/admin/AdminSettingsPage.js'
import { RequirePerm } from './pages/admin/common.js'

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: false,
      staleTime: 30_000,
    },
  },
})

/** 兜底：拖到非投放区时，WebView2/浏览器默认会把文件当导航打开（整页跳到 file://）。
 *  在 window 级 preventDefault 掉这个默认行为；真正的上传逻辑在各拖放区的 onDrop 里。
 *  Tauri 侧另需 tauri.conf.json 的 dragDropEnabled=false，否则 WebView2 的拖放被
 *  Tauri 的 DragDropEvent 接管，DOM 的 drop 事件根本不会触发。 */
window.addEventListener('dragover', (e) => {
  if (e.dataTransfer?.types.includes('Files')) e.preventDefault()
})
window.addEventListener('drop', (e) => {
  if (e.dataTransfer?.types.includes('Files')) e.preventDefault()
})

// 先装采集再渲染：首屏崩溃也要能落一条 web.log
installWebErrorReporting()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <BrowserRouter>
        <Routes>
          <Route path="/setup" element={<SetupPage />} />
          <Route path="/login" element={<LoginPage />} />
          <Route path="/register" element={<RegisterPage />} />
          <Route path="/invite/:token" element={<InvitePage />} />
          <Route element={<RequireAuth />}>
            <Route element={<App />}>
              <Route path="/" element={<RoomsPage />} />
              <Route path="/rooms/:roomId" element={<RoomPage />} />
              <Route path="/settings/profile" element={<ProfilePage />} />
              <Route
                path="/settings/models"
                element={
                  <RequirePerm perm="workspace.models">
                    <ModelsPage />
                  </RequirePerm>
                }
              />
              <Route
                path="/settings/personas"
                element={
                  <RequirePerm perm="workspace.personas">
                    <PersonasPage />
                  </RequirePerm>
                }
              />
              <Route
                path="/settings/skills"
                element={
                  <RequirePerm perm="workspace.skills">
                    <SkillsPage />
                  </RequirePerm>
                }
              />
              <Route
                path="/settings/mcp"
                element={
                  <RequirePerm perm="workspace.mcp">
                    <McpServersPage />
                  </RequirePerm>
                }
              />
              <Route path="/admin" element={<AdminShell />}>
                <Route index element={<AdminIndex />} />
                <Route
                  path="accounts"
                  element={
                    <RequirePerm perm="admin.accounts">
                      <AdminAccountsPage />
                    </RequirePerm>
                  }
                />
                <Route
                  path="departments"
                  element={
                    <RequirePerm perm="admin.departments">
                      <AdminDepartmentsPage />
                    </RequirePerm>
                  }
                />
                <Route
                  path="roles"
                  element={
                    <RequirePerm perm="admin.roles">
                      <AdminRolesPage />
                    </RequirePerm>
                  }
                />
                <Route
                  path="rooms"
                  element={
                    <RequirePerm perm="admin.rooms">
                      <AdminRoomsPage />
                    </RequirePerm>
                  }
                />
                <Route
                  path="settings"
                  element={
                    <RequirePerm perm="admin.settings">
                      <AdminSettingsPage />
                    </RequirePerm>
                  }
                />
              </Route>
            </Route>
          </Route>
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
        </BrowserRouter>
      </QueryClientProvider>
    </ErrorBoundary>
  </StrictMode>,
)
