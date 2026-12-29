# Travel Companion

<p align="center">
  <img src="https://github.com/user-attachments/assets/515e3214-7574-4dbf-923c-fe1c01fb9232" width="70%" />
</p>

<p align="center">
  <img src="https://github.com/user-attachments/assets/e130ec8e-dc98-4d90-ab6d-bfd6b82f6a0d" width="70%" />
</p>

<p align="center">
  <img src="https://github.com/user-attachments/assets/cc624d9e-9b89-4e26-adc4-3c8d10588e89" width="30%" />
  <img src="https://github.com/user-attachments/assets/9bc918e1-c599-4d20-bcbb-9a8657966dcc" width="30%" />
</p>

## Overview

Travel Companion allows you to manage every aspect of your travel, from transportation and lodging to daily activities and checklists. It features real-time collaboration, budget tracking, and offline support, making it the perfect tool for solo travelers and groups alike.

## Key Features

*   **Trip Management**: Create detailed itineraries with drag-and-drop organization using the timeline view.
*   **Collaborative Planning**: Share trips with friends and family with granular permission controls (View/Edit).
*   **Budget & Expenses**: Track spending in real-time with multi-currency support and categorical breakdowns.
*   **Documents**: Store and link PDF tickets, reservations, and files directly to trip items.
*   **Offline Mode**: Access your full itinerary and saved documents without an internet connection.
*   **Brainstorming**: A collaborative canvas for ideas, notes, and locations before the plan is finalized.
*   **Calendar**: Visual overview of all your upcoming trips.
*   **Mobile Friendly**: Fully responsive design with a dedicated mobile experience, including map integration.

## Technical Stack

*   **Frontend**: React, Tailwind CSS, Zustand
*   **Backend**: Node.js, Express
*   **Database**: SQLite
*   **Infrastructure**: Docker

## Getting Started

### Using Docker (Recommended)

1.  Clone the repository.
2.  Configure your environment variables in `docker-compose.yml` or create an `.env` file.
3.  Run the start script:
    ```bash
    ./start.sh
    ```
    The application will be accessible at `http://localhost:5000`.

### Local Development

1.  Install dependencies:
    ```bash
    npm run install-all
    ```
2.  Create a `.env` file in the **server** directory (or root, depending on setup) with the required variables.
3.  Start the development server:
    ```bash
    npm run dev
    ```
    *   Frontend: `http://localhost:3000`
    *   Backend: `http://localhost:5000`

## Configuration

To run the application, you must configure the following environment variables.

### General

| Variable | Description | Default | Required |
| :--- | :--- | :--- | :--- |
| `NODE_ENV` | Environment mode (`production` or `development`) | `development` | No |
| `PORT` | Port for the backend server | `5000` | No |
| `JWT_SECRET` | Secret key for session signing | - | **Yes** |
| `FRONTEND_URL` | Public URL of the app (used in emails) | - | **Yes** |
| `CORS_ORIGINS` | Comma-separated origins allowed to call the API (the public URL, plus `capacitor://localhost,https://localhost` for the Android app) | localhost | In production |
| `TRUST_PROXY` | Set to `1` when running behind a reverse proxy, so rate limits see each visitor's own address | off | Behind a proxy |
| `ALLOW_REGISTRATION` | Set to `false` to close self-service sign-up (existing accounts keep working) | `true` | No |
| `EMAIL_VERIFICATION` | New accounts must confirm their email address before trips can be shared with them. `on` / `off`; by default it is on whenever an SMTP host is configured | auto | No |
| `JWT_EXPIRY` / `JWT_REMEMBER_EXPIRY` | Session lifetime, without and with "Remember me" | `3d` / `30d` | No |
| `UPLOAD_QUOTA_MB` | Document storage per user per trip | `500` | No |
| `UPLOAD_IMAGE_MAX_MB` | Largest cover, banner, avatar or board picture | `15` | No |
| `DB_PATH` / `UPLOADS_DIR` | Alternative locations for the database file and the uploads folder | bundled | No |

### Email Service (SMTP)

Required for sending invitations and trip updates.

| Variable | Description | Example |
| :--- | :--- | :--- |
| `EMAIL_HOST` | SMTP server hostname | `smtp.gmail.com` |
| `EMAIL_PORT` | SMTP port | `587` or `465` |
| `EMAIL_USER` | SMTP username | `user@gmail.com` |
| `EMAIL_PASS` | SMTP password or App Password | `secret` |
| `EMAIL_FROM` | Sender address | `Traveler <noreply@app.com>` |
| `EMAIL_QUEUE_DURATION_MS` | Batch email notification delay (ms) | `3600000` (1hr) |
| `EMAIL_PROCESS_INTERVAL_MS` | Notification processing interval (ms) | `300000` (5min) |

### Client / Frontend

These variables must be available at build time (or runtime for Docker).

| Variable | Description | Required |
| :--- | :--- | :--- |
| `VITE_MAPBOX_TOKEN` | Mapbox public token for map views | **Yes** (if using maps) |
| `VITE_API_URL` | Backend API URL (for local dev) | No (defaults to `/api`) |

## API Keys (Programmatic Access)

You can generate **read-only API keys** from the *Profile* page to query your own data from external tools (dashboards, widgets, scripts) without exposing your session token.

* Keys are prefixed with `trv_` and shown only once at creation — store them somewhere safe.
* Send the key in the `Authorization` header:
  ```
  Authorization: Bearer trv_<your-key>
  ```
* Keys are limited to `GET` / `HEAD` requests. Any write (POST/PUT/PATCH/DELETE) is rejected.
* Keys cannot manage account settings, change passwords, or create/revoke other API keys.
* You can set an optional expiry, and revoke a key at any time from the Profile page.

Common read endpoints useful for widgets:

| Endpoint | Description |
| :--- | :--- |
| `GET /api/auth/me` | Current user |
| `GET /api/trips` | All trips you can see |
| `GET /api/trips/:id` | A trip with members, transport, lodging, activities |
| `GET /api/budgets/trip/:id` | Trip budget + expenses |
| `GET /api/personal-budgets/trip/:id` | Your personal budget for a trip |
| `GET /api/checklists/trip/:id` | Trip checklists |
| `GET /api/brainstorm/trip/:id` | Brainstorm items |

Example:
```bash
curl -H "Authorization: Bearer trv_…" https://your-host/api/trips
```

## License

MIT License.