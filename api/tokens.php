<?php
declare(strict_types=1);

require_once __DIR__ . '/db.php';

header('Content-Type: application/json; charset=UTF-8');

// Token management always requires a browser session (API tokens cannot manage tokens).
$userId = requireAuthenticatedUserId();
$pdo = getDatabaseConnection();
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';

switch ($method) {
    case 'GET':
        handleListTokens($pdo, $userId);
        break;
    case 'POST':
        handleCreateToken($pdo, $userId);
        break;
    case 'DELETE':
        handleRevokeToken($pdo, $userId);
        break;
    default:
        http_response_code(405);
        echo json_encode(['error' => 'Method not allowed']);
        break;
}

function handleListTokens(PDO $pdo, int $userId): void {
    $stmt = $pdo->prepare(
        'SELECT id, name, scope, tokenPrefix, createdAt, lastUsedAt
         FROM api_tokens
         WHERE userId = :userId AND revokedAt IS NULL
         ORDER BY createdAt DESC'
    );
    $stmt->bindValue(':userId', $userId, PDO::PARAM_INT);
    $stmt->execute();

    $tokens = array_map(static function (array $row): array {
        return [
            'id' => (int) $row['id'],
            'name' => (string) $row['name'],
            'scope' => ($row['scope'] ?? 'read') === 'read_write' ? 'read_write' : 'read',
            'tokenPrefix' => (string) $row['tokenPrefix'],
            'createdAt' => (int) $row['createdAt'],
            'lastUsedAt' => $row['lastUsedAt'] !== null ? (int) $row['lastUsedAt'] : null,
        ];
    }, $stmt->fetchAll());

    echo json_encode($tokens);
}

function handleCreateToken(PDO $pdo, int $userId): void {
    $raw = file_get_contents('php://input');
    $data = json_decode(is_string($raw) ? $raw : '', true);
    $name = is_array($data) ? trim((string) ($data['name'] ?? '')) : '';
    $rawScope = is_array($data) ? (string) ($data['scope'] ?? 'read') : 'read';
    $scope = $rawScope === 'read_write' ? 'read_write' : 'read';

    if ($name === '' || strlen($name) > 100) {
        http_response_code(400);
        echo json_encode(['error' => 'Token name must be 1–100 characters']);
        exit;
    }

    $token = 'mb_' . bin2hex(random_bytes(24));
    $tokenPrefix = substr($token, 0, 11);
    $tokenHash = hash('sha256', $token);
    $createdAt = (int) round(microtime(true) * 1000);

    $stmt = $pdo->prepare(
        'INSERT INTO api_tokens (userId, name, scope, tokenPrefix, tokenHash, createdAt)
         VALUES (:userId, :name, :scope, :tokenPrefix, :tokenHash, :createdAt)'
    );
    $stmt->bindValue(':userId', $userId, PDO::PARAM_INT);
    $stmt->bindValue(':name', $name, PDO::PARAM_STR);
    $stmt->bindValue(':scope', $scope, PDO::PARAM_STR);
    $stmt->bindValue(':tokenPrefix', $tokenPrefix, PDO::PARAM_STR);
    $stmt->bindValue(':tokenHash', $tokenHash, PDO::PARAM_STR);
    $stmt->bindValue(':createdAt', $createdAt, PDO::PARAM_INT);
    $stmt->execute();

    http_response_code(201);
    echo json_encode([
        'id' => (int) $pdo->lastInsertId(),
        'name' => $name,
        'scope' => $scope,
        'tokenPrefix' => $tokenPrefix,
        'token' => $token, // Shown once only; only SHA-256 hash is stored.
        'createdAt' => $createdAt,
        'lastUsedAt' => null,
    ]);
}

function handleRevokeToken(PDO $pdo, int $userId): void {
    $id = isset($_GET['id']) ? (int) $_GET['id'] : 0;
    if ($id <= 0) {
        http_response_code(400);
        echo json_encode(['error' => 'Missing token id']);
        exit;
    }

    $stmt = $pdo->prepare(
        'UPDATE api_tokens SET revokedAt = :revokedAt WHERE id = :id AND userId = :userId AND revokedAt IS NULL'
    );
    $stmt->bindValue(':revokedAt', (int) round(microtime(true) * 1000), PDO::PARAM_INT);
    $stmt->bindValue(':id', $id, PDO::PARAM_INT);
    $stmt->bindValue(':userId', $userId, PDO::PARAM_INT);
    $stmt->execute();

    if ($stmt->rowCount() === 0) {
        http_response_code(404);
        echo json_encode(['error' => 'Token not found']);
        exit;
    }

    echo json_encode(['success' => true]);
}
