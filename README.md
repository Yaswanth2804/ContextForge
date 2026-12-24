# ContextForge – AI-Powered Knowledge Retrieval & Conversational Search

React 18, TypeScript and Vite provide the browser client. NestJS serves the API and runs a Bull worker in the same process. PostgreSQL holds accounts, workspace memberships, chat history and document chunks. Redis queues jobs. Uploaded originals stay in the backend upload directory.

Use the knowledge base to search a collection of documents, ask questions with source excerpts, and export conversations as PDF or Markdown. Each account starts with a private workspace. Invite colleagues to share indexed documents while keeping individual chat histories private.

[Local setup](#local-setup) · [First question](#try-a-question) · [API](#api-reference) · [Troubleshooting](#troubleshooting) · [Deployment](#deployment-and-upgrades)

## How the pieces fit together

~~~mermaid
flowchart LR
  UI[React client] -->|HTTP and SSE| API[NestJS API]
  API --> DB[(PostgreSQL)]
  API --> Files[Local uploads]
  API --> Queue[(Redis / Bull)]
  Queue --> Worker[Document worker]
  Files --> Worker
  Worker -->|Chunks and status| DB
  Worker -->|Document text| AI[OpenAI metadata and chat]
  Worker -->|Chunks| Model[Local MiniLM]
  API -->|Question| Model
  Model -->|384 dimensions| Q[(Qdrant)]
  Q -->|Relevant passages| API
  API -->|Question and context| AI
~~~

| Directory | What to look for |
| --- | --- |
| [frontend/src](frontend/src) | React pages, authentication state, HTTP client and streaming chat |
| [backend/src/documents](backend/src/documents) | Upload validation, archive handling, extraction, OCR and background processing |
| [backend/src/embeddings](backend/src/embeddings) | Local inference, vector storage and similarity filters |
| [backend/src/search](backend/src/search) and [chat](backend/src/chat) | Retrieval, message history, prompts, source excerpts and exports |
| [backend/prisma](backend/prisma) | Relational schema and versioned PostgreSQL migrations |

## Local setup

Install Node.js 22, npm, Git and Docker Compose v2. Start Docker and make sure ports 3000, 3001, 5432, 6379 and 6333 are available. You need an OpenAI API key for chat and document metadata. Network access is also needed on first model download.

### 1. Clone and configure

~~~sh
git clone https://github.com/Yaswanth2804/ContextForge.git
cd rag-knowledge-base
node -e "require('node:fs').copyFileSync('backend/.env.example','backend/.env',require('node:fs').constants.COPYFILE_EXCL)"
~~~

The copy command preserves an existing configuration by failing if the file already exists. Run the following command three times to generate independent random values locally.

~~~sh
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
~~~

Edit the new backend/.env file. Keep secrets out of Git and the browser bundle.

| Setting | Local configuration |
| --- | --- |
| POSTGRES_PASSWORD and DATABASE_URL | Use the first generated value as the PostgreSQL password and replace REPLACE_WITH_POSTGRES_PASSWORD in the connection URL with that same value. |
| JWT_SECRET and JWT_REFRESH_SECRET | Use the second and third values respectively. Each must contain at least 32 characters. |
| OPENAI_API_KEY and OPENAI_MODEL | Supply your API key and choose a model available to your account. The default is gpt-4o. Requests may incur charges. |
| REDIS_HOST, REDIS_PORT and QDRANT_URL | Keep the loopback defaults for the bundled Compose services. |
| FRONTEND_URL and CORS_ORIGINS | Use http://localhost:3000 locally. List any additional trusted origins separated by commas. |
| SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD and SMTP_FROM | Required for reset email delivery. Use port 465 for implicit TLS or 587 for STARTTLS. |
| UPLOAD_DIR and MAX_FILE_SIZE | Default storage is backend/uploads when running via npm. The size setting is in bytes. |
| VITE_API_URL | Optional frontend build setting in frontend/.env. The default /api uses the local proxy. |

### 2. Start services and verify the build

~~~sh
npm run setup
npm run infra
npm run migrate
npm run build
npm test
~~~

Setup installs both lockfiles and generates the Prisma client. Compose runs only PostgreSQL, Redis and Qdrant. Check DATABASE_URL before migrating. For an existing database, read [Deployment and upgrades](#deployment-and-upgrades) first. The test command runs backend Jest tests followed by the frontend TypeScript check.

### 3. Run the application

Start the API and worker in one terminal with `npm run api`. In another terminal at the repository root, run `npm run web`. Open [the client](http://localhost:3000) and register a user. There are no seeded accounts. An authorized database operator can grant administrator access by changing the registered user's role in the users table.

Stop both development processes with Ctrl+C and run `npm run stop` to stop the infrastructure while retaining its data volumes.

## Try a question

1. Create a UTF-8 file named **handbook.txt** containing “The library accepts book returns at the east entrance after 6 PM.”
2. Upload it to your workspace and wait for **COMPLETED**. The first upload may take longer while MiniLM downloads.
3. Search for **east entrance** in keyword mode. Then try **Where can I drop off books in the evening?** in semantic mode.
4. Start a chat in the same workspace and ask the evening question. Check the answer and source excerpt against the file. Try a question about weekend opening hours to check how the model handles missing evidence.

## API reference

Open [Swagger UI](http://localhost:3001/docs) for the running API. Routes below include the default /api prefix. Use the access token as a Bearer token for authenticated routes. Keep refresh tokens private.

| Request | Purpose |
| --- | --- |
| POST /api/auth/register or /api/auth/login | Create an account or start a session |
| GET /api/workspaces | Find the workspace ID for uploads and search |
| POST /api/documents/upload | Send multipart fields `file` and `workspaceId` |
| GET /api/documents?workspaceId=… | Check processing status |
| GET /api/search?q=…&workspaceId=…&mode=hybrid | Search by keyword, semantic similarity or both |
| POST /api/chats | Create a conversation with a workspaceId and optional title |
| POST /api/chats/{id}/messages | Send content and optional documentIds. Request text/event-stream for server-sent events. |
| GET /api/chats/{id}/export/pdf or /markdown | Download the conversation in the requested format |

## Indexing and answers

The worker extracts PDF, DOCX, plain text, Markdown, CSV, JSON and image text. Tesseract handles English image OCR. ZIP files can contain supported documents. The per-file ceiling is 50 MiB. ZIPs allow up to 100 entries, with 100 MiB of counted expanded data and a 200-fold expansion limit per entry. Nested ZIP uploads are rejected. Validate resource limits against your workload before exposing uploads to untrusted users.

Xenova/all-MiniLM-L6-v2 produces normalized 384-dimensional vectors locally in batches of eight. Qdrant uses cosine similarity. Search combines semantic and PostgreSQL keyword results by document and chunk. Chat uses semantic retrieval of up to eight chunks at a 0.25 threshold. It sends retrieved text and recent conversation history to OpenAI. Document metadata generation also sends text to OpenAI. Confirm data-sharing permission before uploading sensitive files. The optional GROQ_API_KEY switches chat only and needs a compatible OPENAI_MODEL. Metadata still uses OpenAI and the same model setting.

Source cards show retrieved evidence. They do not establish that each generated claim is supported. Newly indexed PDFs use the parser's page boundaries. Reindex older files to replace approximate page references. CHAT_USD_PER_MILLION_TOKENS is a blended estimate. Zero disables cost estimates. Usage depends on provider reporting.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| API cannot connect to PostgreSQL | Run `docker compose --env-file backend/.env ps`. Compare the URL and password with the credentials used when the volume was first initialized. Editing the environment file alone does not rotate an existing database password. |
| Upload stays pending | Confirm Redis is reachable and the NestJS process is running. Inspect the worker logs for the document ID. |
| Processing fails | Check available memory, upload directory permissions, model download access and the Qdrant connection. Retry after correcting the cause. |
| Search returns no passages | Verify the workspace and document status, then use a distinctive exact phrase in keyword mode to separate extraction problems from vector retrieval problems. |
| Reset request succeeds but no email arrives | The response is intentionally identical for eligible and unknown addresses. Check SMTP credentials, sender configuration and TLS connectivity. |
| Browser requests fail after deployment | Check the configured origin and API prefix. Rebuild the frontend after changing VITE_API_URL. |

## Deployment and upgrades

- The build generates the Prisma client and compiles the app. Apply reviewed migrations separately using npm run migrate. The initial migration is for empty databases. For an existing database created with db push, back it up, compare its schema with the migration, reconcile differences and baseline 0001_init with Prisma migrate resolve only after confirming equivalence. Never apply the initial SQL blindly to a populated database.
- Run npm --prefix backend run start:prod after building. Persist uploads and use the same working directory across restarts. Configure TLS, private database and queue connections, a dedicated upload directory and proxy request limits. The optional frontend nginx configuration expects an upstream named backend on port 3001.
- Set FRONTEND_URL to the exact public origin without a trailing slash. CORS_ORIGINS accepts additional comma-separated origins. Use HTTPS in production. The frontend defaults to /api through the Vite or nginx proxy. Set VITE_API_URL at build time for a different API origin including its prefix. Never put secrets in Vite variables.
- One session per account. A new login, logout, password change or reset invalidates previous credentials. Existing users must sign in again after upgrade. Tokens are browser-persisted. Protect against script injection and review browser storage before public deployment.
- Members share document retrieval. Chat history is private to the creator within an active membership. Document writes require the uploader and a non-viewer role. Review administrator permissions before granting access.
- Keep API and worker dependencies patched. Run a dependency review, scan for secrets again after local changes and exercise real email delivery, OCR, model downloads, streaming and citation quality before public rollout.
