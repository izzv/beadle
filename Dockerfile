FROM node:22-alpine

WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev

COPY . .

# data/ is a volume you want to keep, or you lose every case the container
# is replaced.
VOLUME ["/app/data"]

CMD ["node", "index.js"]
