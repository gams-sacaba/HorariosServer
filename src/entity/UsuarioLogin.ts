import {BaseEntity, Column, Entity, OneToMany, PrimaryGeneratedColumn} from "typeorm";
import {IpUsuario} from "./IpUsuario";

@Entity()
export class UsuarioLogin extends BaseEntity {
    @PrimaryGeneratedColumn()
    id: number
    @Column()
    nombre: string
    @Column({type: "varchar", nullable: true})
    nombreUsuario: string | null
    @Column({type: "varchar", nullable: true})
    clave: string | null
    @Column({type: "varchar", length: 191, charset: "utf8mb4", collation: "utf8mb4_bin", nullable: true, unique: true})
    externalKey: string | null
    @Column({ default: 'admin' }) // valores: 'admin', 'visor'
    rol: string;
    @OneToMany(() => IpUsuario, ip => ip.usuario)
    ips: IpUsuario[];
}
