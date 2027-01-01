FROM node:22-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
ENV API_ORIGIN=http://api:8000 NEXT_TELEMETRY_DISABLED=1
RUN npm run build
CMD ["npm","start"]
