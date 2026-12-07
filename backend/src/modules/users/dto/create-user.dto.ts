import {
  IsEmail,
  IsUUID,
  ValidateIf,
  MinLength,
  MaxLength,
  IsString,
  IsOptional,
} from 'class-validator';

export class CreateUserDto {
  @IsString()
  name!: string;

  @IsEmail({}, { message: 'Valid email required' })
  email!: string;

  @IsOptional()
  @ValidateIf((_object,value)=>value!=='')
  @IsUUID()
  managerId?: string;

  @IsOptional()
  @IsString()
  phone?: string;

  @IsOptional()
  @IsString()
  username?: string;

  @IsOptional()
  @IsString()
  role?: string;

  @IsOptional()
  @IsString()
  departmentId?: string;

  @IsOptional()
  @IsString()
  branchId?: string;

  @IsOptional()
  @IsString()
  @MinLength(12)
  @MaxLength(128)
  password?: string;
}
