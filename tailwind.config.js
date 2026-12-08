/** @type {import('tailwindcss').Config} */
export default {
  content: [
    './src/apps/web/**/*.{tsx,ts,jsx,js}',
  ],
  theme: {
    extend: {
      colors: {
        background: '#050507',
        surface: '#0a0a0f',
        'surface-raised': '#111118',
        accent: '#4f6ef7',
        'status-green': '#34d399',
        'warning-amber': '#f59e0b',
        'error-red': '#ef4444',
      },
      fontFamily: {
        label: ['Space Grotesk', 'sans-serif'],
        body: ['Inter', 'sans-serif'],
      },
    },
  },
  plugins: [],
}
