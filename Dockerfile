# No dependencies: the server is plain Node.js and talks MCP over stdio.
FROM node:22-alpine
WORKDIR /app
COPY package.json ./
COPY src ./src
# Mount your LDtk projects (e.g. -v "$PWD:/projects") and open them with ldtk_open_project.
ENTRYPOINT ["node", "src/server.js"]
