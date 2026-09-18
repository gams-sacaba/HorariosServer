import {Entity, Column, JoinColumn, ManyToOne, PrimaryColumn} from "typeorm";
import {UsuarioLogin} from "./UsuarioLogin";

export type AuthMethod = "LOCAL" | "SIAU";

@Entity()
export class AuthSession {
    @PrimaryColumn({type: "varchar", length: 64})
    id: string;

    @ManyToOne(() => UsuarioLogin, {nullable: false, onDelete: "CASCADE"})
    @JoinColumn({name: "usuarioId"})
    usuario: UsuarioLogin;

    @Column({type: "enum", enum: ["LOCAL", "SIAU"]})
    authMethod: AuthMethod;

    @Column({type: "datetime"})
    createdAt: Date;

    @Column({type: "datetime"})
    expiresAt: Date;

    @Column({type: "text", nullable: true})
    accessToken: string | null;

    @Column({type: "text", nullable: true})
    refreshToken: string | null;

    @Column({type: "datetime", nullable: true})
    refreshExpiresAt: Date | null;

    @Column({type: "varchar", length: 255, nullable: true})
    sid: string | null;

    @Column({type: "datetime", nullable: true})
    accessExpiresAt: Date | null;
}
