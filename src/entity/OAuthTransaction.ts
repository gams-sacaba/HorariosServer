import {Column, Entity, PrimaryColumn} from "typeorm";

@Entity("oauth_transaction")
export class OAuthTransaction {
    @PrimaryColumn({type: "varchar", length: 64})
    id: string;

    @Column({type: "varchar", length: 64, unique: true})
    state: string;

    @Column({type: "varchar", length: 128})
    codeVerifier: string;

    @Column({type: "datetime"})
    createdAt: Date;

    @Column({type: "datetime"})
    expiresAt: Date;
}
