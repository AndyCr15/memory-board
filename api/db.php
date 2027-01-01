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
 * Session-only: API tokens are rejected here so they can never upload files
 * or manage tokens.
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
 * Extracts a Bearer token from the Authorization header across Apache/cPanel SAPIs.
 */
function readBearerToken(): ?string {
    $header = (string) ($_SERVER['HTTP_AUTHORIZATION'] ?? ($_SERVER['REDIRECT_HTTP_AUTHORIZATION'] ?? ''));
    if ($header === '' && function_exists('getallheaders')) {
        $headers = getallheaders();
        if (is_array($headers)) {
            foreach ($headers as $key => $value) {
                if (strtolower((string) $key) === 'authorization') {
                    $header = (string) $value;
                    break;
                }
            }
        }
    }

    if (preg_match('/^Bearer\s+(\S+)$/i', trim($header), $matches) !== 1) {
        return null;
    }

    return $matches[1];
}

/**
 * Validates an API token and returns its owning userId and scope, or null.
 *
 * @return array{userId: int, scope: 'read'|'read_write'}|null
 */
function authenticateApiToken(PDO $pdo, string $token): ?array {
    $hash = hash('sha256', $token);
    $stmt = $pdo->prepare(
        'SELECT id, userId, scope FROM api_tokens WHERE tokenHash = :tokenHash AND revokedAt IS NULL LIMIT 1'
    );
    $stmt->bindValue(':tokenHash', $hash, PDO::PARAM_STR);
    $stmt->execute();
    $row = $stmt->fetch();
    if ($row === false) {
        return null;
    }

    try {
        $touch = $pdo->prepare('UPDATE api_tokens SET lastUsedAt = :now WHERE id = :id');
        $touch->bindValue(':now', (int) round(microtime(true) * 1000), PDO::PARAM_INT);
        $touch->bindValue(':id', (int) $row['id'], PDO::PARAM_INT);
        $touch->execute();
    } catch (Throwable $e) {
        // Non-fatal: still allow the authenticated request.
    }

    $scope = ($row['scope'] ?? 'read') === 'read_write' ? 'read_write' : 'read';
    return ['userId' => (int) $row['userId'], 'scope' => $scope];
}

/**
 * Authenticates either a Bearer API token or a normal browser session.
 *
 * @return array{userId: int, authType: 'session'|'token', scope: 'read'|'read_write'|'session'}
 */
function requireAuthenticatedPrincipal(): array {
    $bearer = readBearerToken();
    if ($bearer !== null) {
        $pdo = getDatabaseConnection();
        $tokenAuth = authenticateApiToken($pdo, $bearer);
        if ($tokenAuth === null) {
            http_response_code(401);
            header('Content-Type: application/json; charset=UTF-8');
            echo json_encode(['error' => 'Invalid or revoked API token']);
            exit;
        }
        return [
            'userId' => $tokenAuth['userId'],
            'authType' => 'token',
            'scope' => $tokenAuth['scope'],
        ];
    }

    return [
        'userId' => requireAuthenticatedUserId(),
        'authType' => 'session',
        'scope' => 'session',
    ];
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

    $pdo->exec(
        "CREATE TABLE IF NOT EXISTS api_tokens (
            id INT AUTO_INCREMENT PRIMARY KEY,
            userId INT NOT NULL,
            name VARCHAR(100) NOT NULL,
            scope VARCHAR(20) NOT NULL DEFAULT 'read',
            tokenPrefix VARCHAR(12) NOT NULL,
            tokenHash VARCHAR(64) NOT NULL UNIQUE,
            createdAt BIGINT NOT NULL,
            lastUsedAt BIGINT NULL,
            revokedAt BIGINT NULL,
            FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE,
            INDEX idx_api_tokens_user (userId, revokedAt)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci"
    );

    // Upgrade api_tokens tables created before scopes existed.
    try {
        $scopeCol = $pdo->query("SHOW COLUMNS FROM api_tokens LIKE 'scope'");
        if ($scopeCol === false || $scopeCol->fetch() === false) {
            $pdo->exec("ALTER TABLE api_tokens ADD COLUMN scope VARCHAR(20) NOT NULL DEFAULT 'read' AFTER name");
        }
    } catch (Throwable $e) {
        // Leave the connection usable.
    }
}
