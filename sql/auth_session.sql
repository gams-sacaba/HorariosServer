CREATE TABLE `auth_session` (
    `id` varchar(64) NOT NULL,
    `usuarioId` int NOT NULL,
    `authMethod` enum('LOCAL', 'SIAU') NOT NULL,
    `createdAt` datetime NOT NULL,
    `expiresAt` datetime NOT NULL,
    `accessToken` text NULL,
    `refreshToken` text NULL,
    `refreshExpiresAt` datetime NULL,
    PRIMARY KEY (`id`),
    KEY `IDX_auth_session_usuarioId` (`usuarioId`),
    CONSTRAINT `FK_auth_session_usuarioId` FOREIGN KEY (`usuarioId`)
        REFERENCES `usuario_login` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB;
