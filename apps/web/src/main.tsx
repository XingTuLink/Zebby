import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { Navigate, Route, Routes } from 'react-router-dom'
import { BrowserRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import './i18n/index.js'
import './styles/tokens.css'
import { App } from './App.js'
import { ProfilePage } from './pages/ProfilePage.js'
import { ModelsPage } from './pages/ModelsPage.js'
import { PersonasPage } from './pages/PersonasPage.js'
import { RoomsPage } from './pages/RoomsPage.js'
import { RoomPage } from './pages/RoomPage.js'

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: false,
      staleTime: 30_000,
    },
  },
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <Routes>
          <Route element={<App />}>
            <Route path="/" element={<RoomsPage />} />
            <Route path="/rooms/:roomId" element={<RoomPage />} />
            <Route path="/settings/profile" element={<ProfilePage />} />
            <Route path="/settings/models" element={<ModelsPage />} />
            <Route path="/settings/personas" element={<PersonasPage />} />
          </Route>
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
)
