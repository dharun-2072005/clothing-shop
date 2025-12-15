// server.js
const express = require("express");
const app = express();
const path = require("path");
const mysql = require("mysql2");
const session = require("express-session");
const https = require("https");

app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.static("public"));

app.use(
  session({
    secret: "barcode_system_secret",
    resave: false,
    saveUninitialized: true,
    cookie: { maxAge: 1000 * 60 * 60 * 8 } // 8 hours
  })
);

// ---------- DB ----------
const db = mysql.createConnection({
  host: "localhost",
  user: "root",
  password: "root",
  database: "factory_outlet"
});
const dbp = db.promise();

// ---------- WHATSAPP CONFIG ----------
const WHATSAPP_TOKEN = process.env.WHATSAPP_TOKEN || null;
const WHATSAPP_NUMBER = process.env.WHATSAPP_NUMBER || "9361472234"; // default target
const WHATSAPP_BUSINESS_NUMBER_ID = process.env.WHATSAPP_BUSINESS_NUMBER_ID || null;

function sendWhatsappMessage(text, to = WHATSAPP_NUMBER) {
  if (!WHATSAPP_TOKEN || !WHATSAPP_BUSINESS_NUMBER_ID) {
    console.log("WhatsApp not configured. Skipping send.");
    return;
  }
  const postData = JSON.stringify({
    messaging_product: "whatsapp",
    to,
    type: "text",
    text: { body: text }
  });

  const options = {
    hostname: "graph.facebook.com",
    path: `/v19.0/${WHATSAPP_BUSINESS_NUMBER_ID}/messages`,
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${WHATSAPP_TOKEN}`,
      "Content-Length": Buffer.byteLength(postData)
    }
  };

  const req = https.request(options, (res) => {
    res.on("data", () => {});
  });
  req.on("error", (e) => console.error("WhatsApp send error:", e));
  req.write(postData);
  req.end();
}

db.connect((err) => {
  if (err) {
    console.error("DB ERROR:", err);
    return;
  }
  console.log("MySQL Connected");
});

// ---------- AUTH HELPERS ----------
function requireAdmin(req, res, next) {
  if (req.session && req.session.role === "admin") return next();
  return res.redirect("/login");
}

function requireEmployeeOrAdmin(req, res, next) {
  if (req.session && (req.session.role === "admin" || req.session.role === "employee"))
    return next();
  return res.redirect("/login");
}

// ---------- LOGIN ----------
app.get("/login", (req, res) => {
  if (req.session?.role === "admin") return res.redirect("/admin");
  if (req.session?.role === "employee") return res.redirect("/camera-scan");
  return res.sendFile(path.join(__dirname, "public/login.html"));
});

app.post("/login", (req, res) => {
  const { username, password } = req.body;

  if (username === "admin" && password === "admin123") {
    req.session.role = "admin";
    return res.json({ success: true, redirect: "/admin" });
  }

  if (username === "emp" && password === "emp123") {
    req.session.role = "employee";
    return res.json({ success: true, redirect: "/camera-scan" });
  }

  return res.status(401).json({ success: false, error: "Invalid username or password" });
});

app.post("/logout", (req, res) => {
  req.session.destroy(() => res.json({ message: "Logged out" }));
});

// ---------- PAGE ROUTES ----------
app.get("/", (req, res) => res.redirect("/login"));

app.get("/add-product", requireEmployeeOrAdmin, (req, res) => {
  res.sendFile(path.join(__dirname, "public/index.html"));
});

app.get("/admin", requireAdmin, (req, res) => {
  res.sendFile(path.join(__dirname, "public/admin.html"));
});

app.get("/camera-scan", requireEmployeeOrAdmin, (req, res) => {
  res.sendFile(path.join(__dirname, "public/camera-scan.html"));
});

app.get("/stock-history", requireAdmin, (req, res) => {
  res.sendFile(path.join(__dirname, "public/stock-history.html"));
});

// ---------- ADD PRODUCT ----------
app.post("/add-product", requireEmployeeOrAdmin, (req, res) => {
  const { product_code, short_code, name, size, price, quantity } = req.body;

  if (!product_code || !name) {
    return res.status(400).json({ message: "product_code and name required" });
  }

  db.query("SELECT * FROM products WHERE product_code=?", [product_code], (err, results) => {
    if (err) {
      console.error("DB SELECT ERROR:", err);
      return res.status(500).json({ message: "Database error" });
    }

    if (results && results.length > 0) {
      const newQty = results[0].quantity + Number(quantity || 0);
      db.query("UPDATE products SET quantity=? WHERE product_code=?", [newQty, product_code], (uErr) => {
        if (uErr) console.error("DB UPDATE ERROR:", uErr);
        db.query(
          "INSERT INTO stock_history (product_code, action, quantity_change) VALUES (?, ?, ?)",
          [product_code, "STOCK_ADDED", Number(quantity || 0)]
        );
        return res.json({ message: "Quantity merged (updated)!" });
      });
      return;
    }

    db.query(
      "INSERT INTO products (product_code, short_code, name, size, price, quantity) VALUES (?, ?, ?, ?, ?, ?)",
      [product_code, short_code || null, name, size, price || 0, quantity || 0],
      (iErr) => {
        if (iErr) {
          console.error("DB INSERT ERROR:", iErr);
          return res.status(500).json({ message: "Insert failed" });
        }
        db.query(
          "INSERT INTO stock_history (product_code, action, quantity_change) VALUES (?, ?, ?)",
          [product_code, "NEW_PRODUCT", Number(quantity || 0)]
        );
        return res.json({ message: "Product Added!" });
      }
    );
  });
});

// ---------- GET PRODUCTS (ADMIN) ----------
app.get("/products", requireAdmin, (req, res) => {
  db.query("SELECT * FROM products ORDER BY id DESC", (err, results) => {
    if (err) {
      console.error("DB SELECT ERROR:", err);
      return res.status(500).json({ error: "Database error" });
    }
    res.json({ products: results || [] });
  });
});

// ---------- UPDATE PRODUCT ----------
app.post("/update-product/:id", requireAdmin, (req, res) => {
  const id = req.params.id;
  const { product_code, short_code, name, size, price, quantity } = req.body;

  db.query(
    `UPDATE products SET product_code=?, short_code=?, name=?, size=?, price=?, quantity=? WHERE id=?`,
    [product_code, short_code, name, size, price, quantity, id],
    (err) => {
      if (err) {
        console.error("DB UPDATE ERROR:", err);
        return res.status(500).json({ error: "Update failed" });
      }
      db.query(
        "INSERT INTO stock_history (product_code, action, quantity_change) VALUES (?, ?, 0)",
        [product_code, "PRODUCT_UPDATED"]
      );
      res.json({ message: "Product Updated!" });
    }
  );
});

// ---------- DELETE PRODUCT ----------
app.post("/delete-product/:id", requireAdmin, (req, res) => {
  const id = req.params.id;
  db.query("SELECT * FROM products WHERE id=?", [id], (err, rows) => {
    if (err) {
      console.error("DB SELECT ERROR:", err);
      return res.status(500).json({ error: "Database error" });
    }
    if (!rows || rows.length === 0) return res.status(404).json({ error: "Not found" });

    const code = rows[0].product_code;
    db.query("DELETE FROM products WHERE id=?", [id], (dErr) => {
      if (dErr) console.error("DB DELETE ERROR:", dErr);
      db.query(
        "INSERT INTO stock_history (product_code, action, quantity_change) VALUES (?, ?, 0)",
        [code, "PRODUCT_DELETED"]
      );
      res.json({ message: "Product Deleted!" });
    });
  });
});

// ---------- SCAN SALE (GET or POST) ----------
app.all("/scan-sale/:code", requireEmployeeOrAdmin, (req, res) => {
  const code = String(req.params.code).trim().toUpperCase();

  db.query(
    "SELECT * FROM products WHERE product_code=? OR short_code=? LIMIT 1",
    [code, code],
    (err, results) => {
      if (err) {
        console.error("DB SELECT ERROR:", err);
        return res.status(500).json({ error: "Database error" });
      }
      if (!results || results.length === 0) return res.json({ error: "Product Not Found" });

      const p = results[0];
      if (p.quantity <= 0) return res.json({ error: "OUT OF STOCK" });

      const newQty = p.quantity - 1;

      db.query("UPDATE products SET quantity=? WHERE id=?", [newQty, p.id], (uErr) => {
        if (uErr) console.error("DB UPDATE ERROR:", uErr);

        db.query(
          "INSERT INTO sales (product_code, short_code, name, size, price, quantity) VALUES (?, ?, ?, ?, ?, 1)",
          [p.product_code, p.short_code, p.name, p.size, p.price],
          (sErr) => {
            if (sErr) console.error("DB INSERT SALES ERROR:", sErr);

            db.query(
              "INSERT INTO stock_history (product_code, action, quantity_change) VALUES (?, ?, -1)",
              [p.product_code, "STOCK_REDUCED"]
            );

            // notify sale
            const msg = `Sale Alert\nProduct: ${p.name}\nCode: ${p.product_code}\nSize: ${p.size}\nPrice: ₹${p.price}\nRemaining: ${newQty}`;
            sendWhatsappMessage(msg);

            return res.json({
              name: p.name,
              size: p.size,
              price: p.price,
              quantity: newQty,
              warning: newQty < 10 ? `LOW STOCK: ${newQty} LEFT` : ""
            });
          }
        );
      });
    }
  );
});

// ---------- DASHBOARD SUMMARY ----------
app.get("/dashboard-summary", requireAdmin, async (req, res) => {
  try {
    const [cols] = await dbp.query(`SHOW COLUMNS FROM sales`);
    const colName =
      (cols || [])
        .map((r) => String(r.Field).toLowerCase())
        .find((c) => ["created_at", "time", "timestamp", "date"].includes(c)) ||
      null;
    const dateExpr = colName ? `DATE(${db.escapeId(colName)})` : null;
    const whereToday = dateExpr ? `WHERE ${dateExpr} = CURDATE()` : "";

    const [[today]] = await dbp.query(
      `SELECT COALESCE(SUM(quantity),0) AS total_qty,
              COALESCE(SUM(price*quantity),0) AS total_amount,
              COUNT(DISTINCT product_code) AS unique_products
       FROM sales
       ${whereToday}`
    );

    const [topProducts] = await dbp.query(
      `SELECT name, product_code, COALESCE(SUM(quantity),0) AS qty,
              COALESCE(SUM(price*quantity),0) AS revenue
       FROM sales
       ${whereToday}
       GROUP BY product_code, name
       ORDER BY qty DESC
       LIMIT 5`
    );

    const tsCol = colName ? db.escapeId(colName) : "NOW()";
    const [recentSales] = await dbp.query(
      `SELECT name, product_code, quantity, price,
              DATE_FORMAT(COALESCE(${tsCol}, NOW()), '%Y-%m-%d %H:%i') AS ts
       FROM sales
       ORDER BY COALESCE(${tsCol}, NOW()) DESC
       LIMIT 8`
    );

    const [lowStock] = await dbp.query(
      `SELECT name, product_code, quantity
       FROM products
       WHERE quantity < 10
       ORDER BY quantity ASC
       LIMIT 5`
    );

    res.json({
      today,
      top_products: topProducts,
      recent_sales: recentSales,
      low_stock: lowStock
    });
  } catch (err) {
    console.error("DASHBOARD ERROR:", err);
    res.status(500).json({ error: "Failed to load dashboard" });
  }
});

// ---------- STOCK HISTORY ----------
app.get("/history", requireAdmin, (req, res) => {
  db.query("SELECT * FROM stock_history ORDER BY time DESC", (err, results) => {
    if (err) {
      console.error("DB SELECT ERROR:", err);
      return res.status(500).json({ error: "Database error" });
    }
    res.json({ history: results || [] });
  });
});

// send latest history to WhatsApp (limited list to keep message short)
app.post("/history/send", requireAdmin, async (req, res) => {
  try {
    const [rows] = await dbp.query(
      "SELECT product_code, action, quantity_change, time FROM stock_history ORDER BY time DESC LIMIT 15"
    );
    if (!rows || rows.length === 0) return res.json({ message: "No history to send" });
    const lines = rows
      .map(
        (r) =>
          `${r.time || ""} | ${r.product_code} | ${r.action} | ${r.quantity_change}`
      )
      .join("\n");
    const text = `Stock History (latest 15)\n${lines}`;
    sendWhatsappMessage(text);
    res.json({ message: "History sent to WhatsApp (if configured)" });
  } catch (e) {
    console.error("HISTORY SEND ERROR:", e);
    res.status(500).json({ error: "Failed to send history" });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Server running → http://localhost:${PORT}/login`));
