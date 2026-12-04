# TaskFlow backend

Express and Mongoose API for the local VAPT practice application. The API mounts 45 application operations under `/api/v1`.

## Start from the project root

Install Node.js 22.12+, install MongoDB Community Server as a local Windows service, then run `setup.ps1` and `start.ps1` from the project root. See the root [README](../README.md). Docker is not required.

Manual startup uses `npm ci`, `npm run initialize:dev`, and `npm run dev`. Set `MONGODB_URI` to `mongodb://127.0.0.1:27017/taskflow_vapt_test` before initialization. The initializer seeds only when the database is empty and never removes records.

`npm run reset:test` is a separate, explicit destructive reset command. It is guarded to a loopback MongoDB database named `taskflow_vapt_test` and requires the confirmation flag configured in that script. Do not run it when existing records must be retained.

## Checks and API docs

```powershell
npm test
npm run postman:generate
```

Integration tests require a running MongoDB and the seeded local test database. Swagger UI: `http://127.0.0.1:5000/api/v1/docs/`; OpenAPI JSON: `http://127.0.0.1:5000/api/v1/openapi.json`.
