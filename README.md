# Agentic AI Website Driver

Agentic AI Website Driver ek full-stack AI SaaS platform hai jo businesses ko configurable AI chat agents, visitor lead management, database aur spreadsheet-based answers, AI website generation, subscriptions, aur super-admin governance provide karta hai.

## Key Features

### AI Agent Management
- Business aur agent setup create/update
- Custom agent name, business name, aur business description
- AI provider aur model selection
- Tenant-specific API key support
- Embed widget ke liye unique agent ID aur public agent link
- Nodemon-based development workflow

### AI Chat and Voice Widget
- Embeddable JavaScript chat widget
- Text chat, voice recognition, aur call-style UI
- Visitor-specific local session ID
- Browser location tracking
- Chat quota enforcement
- English aur Roman Urdu friendly responses
- Visitor chat history aur lead profile retention
- Socket.IO real-time communication gateway

### Lead and Customer Memory
- Lead registration with name, email, aur phone
- Visitor-to-lead matching
- Duplicate lead and chat-session merging
- Verified customer profile memory
- Unrecognized email handling
- Previous conversation history context
- Lead history and chat analytics

### Database and Spreadsheet Intelligence
- MySQL database connection setup
- Database, table, column, aur table-role configuration
- Excel/CSV tab inspection
- Excel sheet import and table setup
- Selective column and row context
- Keyword-filtered database context for AI answers
- Saved database setup management
- Dashboard database, table, aur spreadsheet tools

### AI Website Builder
- Standard aur custom website generation modes
- AI-generated prompt assistance
- Custom business content aur missing-field handling
- Website version tracking
- Image upload support
- Public live website links through unique slugs
- Website publish/unpublish status
- Tenant website listing, editing, aur deletion
- Generated website administration

### Plan and Subscription System
- Free, Basic, Silver, aur Golden plans
- 30-day plan validity
- Plan-specific chat limits
- Carry-over chat support
- Manual payment slip upload
- Plan upgrade and resubscription requests
- Pending, active, suspended, expired, aur inactive states
- Grace-period and expiry lifecycle checks
- Quota exhaustion and renewal handling
- 5-day expiry reminders and subscription logs
- Automatic subscription lifecycle interval

### Website Plan Limits

| Plan | Chat Limit | Websites | Prompt Support | Images |
|---|---:|---:|---|---|
| Free | 15 | 0 | Disabled | Disabled |
| Basic | 500 | 1 | 500 characters | Disabled |
| Silver | 3000 | 3 | AI prompt enabled | 3 images |
| Golden | 15000 / unlimited usage | 8 | AI prompt enabled | Up to 10 |

Website image validation currently limits uploads to supported image formats and applies the configured maximum image size.

### Super Admin Dashboard
- Admin login
- Platform statistics
- Business and tenant listing
- Complete business 360-degree details
- Plan, status, aur subscription management
- Business deletion
- Pending and expired subscription alerts
- System announcements and broadcasts
- Plan CRUD operations
- Popular-plan marking
- Subscription governance actions
- Audit and security-oriented models

### Dashboard Analytics
- Dashboard statistics
- Chat analytics
- Visitor chat history
- Lead history
- Recent database setups
- Excel sheet extraction
- Agent chat and database interaction tools

## Technology Stack

- **Runtime:** Node.js
- **Backend:** Express.js
- **Database:** MongoDB with Mongoose
- **Optional SQL:** MySQL2
- **Authentication:** JWT and bcrypt
- **Real-time:** Socket.IO
- **AI Providers:** Groq, OpenRouter-compatible endpoints, and optional external agent API
- **File Handling:** Multer
- **Email:** Nodemailer
- **Location:** geoip-lite
- **Spreadsheet:** XLSX
- **Frontend:** Static HTML, CSS, and JavaScript

## Project Structure

```text
ai-agent/
|-- server.js                 # Express, Socket.IO, routes, and server startup
|-- public/                   # Static landing, auth, dashboard, and widget assets
|-- routes/                  # REST API route definitions
|-- controller/              # Business logic and API handlers
|-- models/                  # Mongoose schemas and Python data schemas
|-- middleware/              # JWT and chat security middleware
|-- config/                  # Database and website plan configuration
|-- uploads/                 # Payment slips, Excel files, images, and generated assets
|-- package.json
`-- README.md
```

## Prerequisites

- Node.js 18 or newer
- MongoDB Atlas or a local MongoDB instance
- npm
- Optional MySQL database for database-connected agent features
- API credentials for enabled AI providers

## Installation

Clone the repository and install dependencies:

```bash
git clone https://github.com/hasnainasif0761/Agentic-Ai-Website-Driver.git
cd Agentic-Ai-Website-Driver
npm install
```

## Environment Configuration

Create a `.env` file in the project root.

```env
PORT=5000
MONGO_URI=mongodb://127.0.0.1:27017/agentic-ai
JWT_SECRET=replace-with-a-long-random-secret

GROQ_API_KEY=
OPENROUTER_API_KEY=
GEMINI_API_KEY=
TENANT_AI_BASE_URL=https://api.openai.com/v1

PYTHON_AGENT_URL=http://127.0.0.1:8000/api/agent
BASE_URL=http://localhost:5000

SUPERADMIN_EMAIL=
ADMIN_EMAIL=
OWNER_EMAIL=
GMAIL_APP_PASSWORD=

MAX_WEBSITE_IMAGE_KB=1024
```

Notes:
- The Node server currently listens on port `5000` in `server.js`.
- `MONGO_URI` should be configured in `config/db.js` or its connection logic should be updated to use `process.env.MONGO_URI`.
- `JWT_SECRET` is used for tenant and admin authentication.
- Never commit real API keys, database credentials, tokens, or payment credentials.
- If an external Python/FastAPI agent is configured, set `PYTHON_AGENT_URL` to its `/api/agent` endpoint.

## Running the Application

Development mode:

```bash
npm run dev
```

Direct Node mode:

```bash
node server.js
```

Open:

- Landing page: `http://localhost:5000`
- Dashboard: `http://localhost:5000/dashboard`
- Authentication: `http://localhost:5000/authentication.html`

## Embedding the Chat Widget

The public widget script expects a `data-agent-id` attribute:

```html
<script
  src="https://agentic-ai-website-driver.vercel.app/widget.js"
  data-agent-id="YOUR_AGENT_ID"
></script>
```

The widget stores a visitor ID locally and sends chat activity to the configured public chat endpoints.

## Main API Areas

| Area | Base Path |
|---|---|
| Authentication | `/api/auth` |
| Agent setup | `/api/agentDash` |
| Dashboard | `/api/dashboard` |
| Public chat and leads | `/api/public` |
| Website builder | `/api/websites` and `/api/dashboard` |
| Subscriptions | `/api/upgrade` |
| Admin | `/api/admin` |

Representative endpoints:

- `POST /api/auth/registerUser`
- `POST /api/auth/login`
- `POST /api/agentDash/save-agent`
- `GET /api/agentDash/get-agent`
- `POST /api/public/register-lead`
- `POST /api/public/chat`
- `GET /api/public/agent/:id`
- `POST /api/dashboard/connect-db`
- `POST /api/dashboard/save-setup`
- `POST /api/dashboard/generate-website`
- `GET /api/dashboard/websites`
- `PUT /api/upgrade/upgrade-plan`
- `GET /api/upgrade/status`
- `POST /api/admin/login`
- `GET /api/admin/stats`

## Real-Time Communication

Socket.IO accepts a `user_speak` event and forwards text to the configured Python AI service. It returns a result through the `agent_reply` event. If the external agent is unavailable, the Node gateway sends a fallback Urdu response.

## Deployment Notes

- Use a persistent upload storage provider for production.
- Configure MongoDB connection credentials through environment variables.
- Replace hardcoded service URLs with environment-based URLs.
- Configure CORS restrictions for production domains.
- Rotate every credential previously committed or exposed.
- Use HTTPS for payment slips, authentication, and AI widget traffic.
- Add automated tests and CI before production rollout.

## Security Recommendations

- Keep JWT secrets and provider API keys server-side.
- Do not store or return raw API credentials to clients.
- Enforce authorization checks on every administrative route.
- Validate uploaded file MIME types, extensions, sizes, and storage names.
- Add request limits and CSRF/origin protection where applicable.
- Protect database credentials and avoid exposing connection details.
- Review retained chat, lead, and visitor data against your privacy policy.

## Testing

The repository currently does not include an implemented automated test suite:

```bash
npm test
```

At present, this command is a placeholder and does not run tests.
