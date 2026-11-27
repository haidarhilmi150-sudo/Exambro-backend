FROM node:18-alpine

WORKDIR /app

# Copy package files first for better layer caching
COPY package.json ./
RUN npm install --omit=dev

# Copy the rest of the app
COPY . .

# Back4app (and most container hosts) inject PORT; default to 3000 if not set
ENV PORT=3000
EXPOSE 3000

CMD ["node", "server.js"]
