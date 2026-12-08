import { defineConfig } from "prisma/config";

export default defineConfig({
  schema: "prisma/schema.prisma",
  datasource: {
    // schema.prisma is only the type source (the D1 read client is generated
    // from it); production uses database/cloudflare SQL migrations. Generation
    // and validation never connect, so the URL is a fixed placeholder.
    url: "postgresql://placeholder@localhost:5432/placeholder",
  },
});
