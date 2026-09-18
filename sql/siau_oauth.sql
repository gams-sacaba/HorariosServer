ALTER TABLE `usuario_login`
    MODIFY COLUMN `nombreUsuario` varchar(255) NULL,
    MODIFY COLUMN `clave` varchar(255) NULL,
    ADD COLUMN `externalKey` varchar(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL,
    ADD UNIQUE KEY `UQ_usuario_login_externalKey` (`externalKey`);

ALTER TABLE `auth_session`
    ADD COLUMN `sid` varchar(255) NULL,
    ADD COLUMN `accessExpiresAt` datetime NULL;

CREATE TABLE `oauth_transaction` (
    `id` varchar(64) NOT NULL,
    `state` varchar(64) NOT NULL,
    `codeVerifier` varchar(128) NOT NULL,
    `createdAt` datetime NOT NULL,
    `expiresAt` datetime NOT NULL,
    PRIMARY KEY (`id`),
    UNIQUE KEY `UQ_oauth_transaction_state` (`state`)
) ENGINE=InnoDB;
