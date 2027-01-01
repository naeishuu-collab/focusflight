import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { start } from './store'
import './styles.css'

const root = createRoot(document.getElementById('root')!)
start().then(
  () => root.render(<StrictMode><App /></StrictMode>),
  (e) => root.render(<p className="fatal">FocusFlight: {String(e)}</p>),
)
