FROM node:22-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY index.js server.js ./
USER node
EXPOSE 3000
CMD ["npm", "start"]
