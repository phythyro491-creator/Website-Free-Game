# FreeGames

Free game downloads plus paid games bought with a wallet balance.
Stack: HTML + CSS + vanilla JS (front end) and Node.js + Express (back end).

## Run it

    npm install
    cp .env.example .env      # then edit .env (set JWT_SECRET and ADMIN_KEY)
    npm start                 # open http://localhost:3000

Generate a secret: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`

## Folders

    server.js            API: signup/login, wallet orders, buy, admin
    data/games.json      game catalog (prices in cents: 2999 = $29.99)
    data/db.json         users and orders (created automatically, keep private)
    public/              index.html, style.css, app.js

## Add or edit a game

Open `data/games.json` and add an entry:

    { "id": "my-game", "n": "My Game", "c": "Action", "d": "Short description",
      "u": "https://official-link", "p": 0, "r": 50 }

- `p` = price in cents (0 = free), `r` = popularity (higher shows on page 1)
- `c` = Action, Strategy, RPG, Casual or Open-source
- Restart the server after editing.

## Real payments (important)

DEMO_PAYMENTS=true credits money instantly with no real payment. Use it for testing only.

For real use set DEMO_PAYMENTS=false. Then a top-up stays pending until you approve it
after you see the money arrive in your ABA/Wing account:

    # list orders users say they paid
    curl -H "x-admin-key: YOUR_ADMIN_KEY" http://localhost:3000/api/admin/orders
    # approve (credits the wallet) or reject
    curl -X POST -H "x-admin-key: YOUR_ADMIN_KEY" http://localhost:3000/api/admin/orders/ORDER_ID/approve
    curl -X POST -H "x-admin-key: YOUR_ADMIN_KEY" http://localhost:3000/api/admin/orders/ORDER_ID/reject

To show your own KHQR, put `khqr.png` in `public/` and change `qr()` in `public/app.js`
to return `<img src="/khqr.png" alt="KHQR">`.
Later you can connect Bakong/ABA PayWay webhooks to call the same credit logic automatically.

## Before going live

- Use HTTPS and set NODE_ENV=production (cookies become secure-only).
- Back up data/db.json, or move to SQLite/PostgreSQL when you have many users.
- Only sell games you are licensed to sell. Otherwise link to official stores (Steam, Epic).
- Host on a Node server: Render, Railway, Fly.io or a VPS. Cloudflare Pages/Netlify only host static files.


## Admin dashboard

Open `http://localhost:3000/admin` and sign in with the `ADMIN_KEY` value from your private `.env` file.

The admin dashboard includes:
- Live store statistics, including registered users and combined wallet balances.
- User list, game ownership and transaction counts.
- All top-up orders with payment status.
- Approve / reject actions for pending orders.
- A combined transaction history and game library overview.

Admin access uses a short-lived, HTTP-only, same-site cookie. The admin key is checked on the server and is not saved in browser storage. Existing `x-admin-key` scripts continue to work.

**Payment mode:** Keep `DEMO_PAYMENTS=true` only for local testing. In this mode, a top-up is credited immediately when the customer confirms it. For manual review, set `DEMO_PAYMENTS=false`, restart the server, and approve an order only after verifying the payment arrived in your ABA/Wing account. Do not use demo payment mode for real customer payments.

Never upload your `.env` or `data/db.json` to a public repository.
