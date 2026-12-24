<?php
declare(strict_types=1);

require_once __DIR__ . '/config.php';

// -----------------------------------------------------------------------------
// Server-Timing: per-step durations, readable in DevTools (Network → Timing)
// and logged by the client as [perf] server lines.
// -----------------------------------------------------------------------------
$GLOBALS['__timingMarks'] = [];
$GLOBALS['__timingLast'] = (float) ($_SERVER['REQUEST_TIME_FLOAT'] ?? microtime(true));

/** Records the time since the previous mark under $name (ms). */
function timingMark(string $name): void {
    $now = microtime(true);
    $GLOBALS['__timingMarks'][] = [$name, ($now - $GLOBALS['__timingLast']) * 1000];
    $GLOBALS['__timingLast'] = $now;
}

/** Sends the Server-Timing header. Call before the response body is echoed. */
function sendServerTiming(): void {
    if (headers_sent()) return;
    $parts = [];
    $start = (float) ($_SERVER['REQUEST_TIME_FLOAT'] ?? $GLOBALS['__timingLast']);
    foreach ($GLOBALS['__timingMarks'] as [$name, $ms]) {
        $parts[] = sprintf('%s;dur=%.1f', preg_replace('/[^a-z0-9_-]/i', '-', $name), $ms);
    }
    $parts[] = sprintf('total;dur=%.1f', (microtime(true) - $start) * 1000);
    header('Server-Timing: ' . implode(', ', $parts));
}

timingMark('php-boot'); // request received → scripts loaded

function getDatabaseConnection(): PDO {
    static $pdo = null;

    if ($pdo === null) {
        $dsn = sprintf('mysql:host=%s;dbname=%s;charset=utf8mb4', DB_HOST, DB_NAME);

        $options = [
            PDO::ATTR_ERRMODE            => PDO::ERRMODE_EXCEPTION,
            PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
            PDO::ATTR_EMULATE_PREPARES   => false,
        ];

        try {
            $pdo = new PDO($dsn, DB_USER, DB_PASS, $options);
            timingMark('db-connect');
        } catch (PDOException $e) {
            http_response_code(500);
            header('Content-Type: application/json; charset=UTF-8');
            echo json_encode(['error' => 'Database connection failure']);
            exit;
        }

        // Schema setup must not take down the whole API if one table fails.
        try {
            initializeDatabaseSchema($pdo);
        } catch (Throwable $e) {
            // Core tables may already exist; remember-token table is optional.
        }
        timingMark('db-schema');
    }

    return $pdo;
}

/**
 * Returns the authenticated tenant id or exits with HTTP 401.
 */
function requireAuthenticatedUserId(): int {
    ensureAuthenticatedSession();

    if (empty($_SESSION['userId'])) {
        http_response_code(401);
        header('Content-Type: application/json; charset=UTF-8');
        echo json_encode(['error' => 'Unauthorized']);
        exit;
    }

    return (int) $_SESSION['userId'];
}

/**
 * Start the PHP session and restore a signed remember cookie when the
 * host has already deleted the PHP session file.
 */
function ensureAuthenticatedSession(): void {
    startAppSession();

    if (!empty($_SESSION['userId'])) {
        issuePersistentAuthCookie((int) $_SESSION['userId']);
        return;
    }

    $userId = readPersistentAuthUserId();
    if ($userId === null) {
        return;
    }

    try {
        $pdo = getDatabaseConnection();
        $stmt = $pdo->prepare('SELECT id, username FROM users WHERE id = :id LIMIT 1');
        $stmt->execute([':id' => $userId]);
        $user = $stmt->fetch();
        if ($user === false) {
            clearAppCookie(AUTH_COOKIE_NAME);
            return;
        }
        $_SESSION['userId'] = (int) $user['id'];
        $_SESSION['username'] = (string) $user['username'];
        issuePersistentAuthCookie((int) $user['id']);
    } catch (Throwable $e) {
        // Cookie was valid. Keep them in even if the username lookup fails.
        $_SESSION['userId'] = $userId;
    }
}

/**
 * Password check already succeeded. Session + cookie only — no extra tables.
 */
function establishUserSession(int $userId, string $username): void {
    if (session_status() !== PHP_SESSION_ACTIVE) {
        startAppSession();
    }

    $_SESSION['userId'] = $userId;
    $_SESSION['username'] = $username;
    issuePersistentAuthCookie($userId);
}

function clearRememberedLogin(): void {
    clearAppCookie(AUTH_COOKIE_NAME);
}

function initializeDatabaseSchema(PDO $pdo): void {
    $pdo->exec(
        "CREATE TABLE IF NOT EXISTS users (
            id INT AUTO_INCREMENT PRIMARY KEY,
            username VARCHAR(50) NOT NULL UNIQUE,
            passwordHash VARCHAR(255) NOT NULL,
            createdAt DATETIME DEFAULT CURRENT_TIMESTAMP
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci"
    );

    $pdo->exec(
        "CREATE TABLE IF NOT EXISTS memories (
            id VARCHAR(36) PRIMARY KEY,
            userId INT NOT NULL,
            title VARCHAR(255) NOT NULL,
            contentHtml LONGTEXT NOT NULL,
            contentText LONGTEXT NOT NULL,
            tags JSON NOT NULL,
            attachments JSON NOT NULL,
            colorTheme VARCHAR(32) NOT NULL DEFAULT 'note-paper',
            isPinned TINYINT(1) DEFAULT 0,
            orderIndex INT DEFAULT 0,
            createdAt BIGINT NOT NULL,
            updatedAt BIGINT NOT NULL,
            deletedAt BIGINT NULL,
            FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE,
            INDEX idx_user_memories (userId, isPinned, updatedAt)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci"
    );

    // Existing installs created the table before Trash existed. A failure
    // here must not prevent login; listing memories is the only caller.
    try {
        $column = $pdo->query("SHOW COLUMNS FROM memories LIKE 'deletedAt'");
        if ($column === false || $column->fetch() === false) {
            $pdo->exec('ALTER TABLE memories ADD COLUMN deletedAt BIGINT NULL');
        }
    } catch (Throwable $e) {
        // Leave the connection usable.
    }
}
