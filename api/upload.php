<?php
declare(strict_types=1);

require_once __DIR__ . '/db.php';

header('Content-Type: application/json; charset=UTF-8');

requireAuthenticatedUserId();

if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    http_response_code(405);
    echo json_encode(['error' => 'Method not allowed']);
    exit;
}

if (!isset($_FILES['file']) || $_FILES['file']['error'] !== UPLOAD_ERR_OK) {
    http_response_code(400);
    echo json_encode(['error' => 'No file uploaded or upload error']);
    exit;
}

$file = $_FILES['file'];
$maxBytes = 1024 * 1024; // 1 MB limit

// Strict size enforcement
if ($file['size'] > $maxBytes) {
    http_response_code(413);
    echo json_encode(['error' => 'File size exceeds maximum 1 MB limit']);
    exit;
}

// Server-side MIME validation using magic bytes
$finfo = finfo_open(FILEINFO_MIME_TYPE);
$mimeType = finfo_file($finfo, $file['tmp_name']);
finfo_close($finfo);

// Sanitize original file name and extract extension safely
$originalName = basename($file['name']);
$extension = strtolower(pathinfo($originalName, PATHINFO_EXTENSION));

// Strict allowlist mapping safe extensions to permitted magic-byte MIME types.
// Active web content (php, html, js, svg, xml, etc.) is intentionally excluded.
$allowedTypes = [
    'png'  => ['image/png'],
    'jpg'  => ['image/jpeg'],
    'jpeg' => ['image/jpeg'],
    'gif'  => ['image/gif'],
    'webp' => ['image/webp'],
    'pdf'  => ['application/pdf'],
    'txt'  => ['text/plain'],
    'md'   => ['text/plain', 'text/markdown', 'text/x-markdown'],
    'csv'  => ['text/plain', 'text/csv', 'application/csv'],
    'json' => ['application/json', 'text/plain'],
    'rtf'  => ['application/rtf', 'text/rtf', 'text/plain'],
    'doc'  => ['application/msword', 'application/octet-stream'],
    'docx' => ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/zip'],
    'xls'  => ['application/vnd.ms-excel', 'application/octet-stream'],
    'xlsx' => ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/zip'],
    'ppt'  => ['application/vnd.ms-powerpoint', 'application/octet-stream'],
    'pptx' => ['application/vnd.openxmlformats-officedocument.presentationml.presentation', 'application/zip'],
    'odt'  => ['application/vnd.oasis.opendocument.text', 'application/zip'],
    'ods'  => ['application/vnd.oasis.opendocument.spreadsheet', 'application/zip'],
    'odp'  => ['application/vnd.oasis.opendocument.presentation', 'application/zip'],
    'zip'  => ['application/zip', 'application/x-zip-compressed'],
    'gz'   => ['application/gzip', 'application/x-gzip'],
];

if ($extension === '' || !isset($allowedTypes[$extension])) {
    http_response_code(400);
    echo json_encode(['error' => 'Disallowed file format']);
    exit;
}

if (!is_string($mimeType) || !in_array($mimeType, $allowedTypes[$extension], true)) {
    http_response_code(400);
    echo json_encode(['error' => 'File content does not match allowed MIME type']);
    exit;
}

$uniqueId = bin2hex(random_bytes(16));
$storedFilename = $uniqueId . ($extension ? '.' . $extension : '');
$destination = __DIR__ . '/uploads/' . $storedFilename;

if (!move_uploaded_file($file['tmp_name'], $destination)) {
    http_response_code(500);
    echo json_encode(['error' => 'Failed to save file to uploads folder']);
    exit;
}

echo json_encode([
    'id' => $uniqueId,
    'name' => $originalName,
    'size' => $file['size'],
    'mimeType' => $mimeType,
    'storedFilename' => $storedFilename,
]);