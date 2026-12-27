FROM registry.access.redhat.com/ubi10/nodejs-24-minimal

ENV NODE_ENV=production

# Install dependencies first, so they are cached until package.json changes
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY . .

EXPOSE 3000
CMD ["node", "src/index.js"]
